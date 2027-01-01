"""SEC 8-K earnings-disclosure research separated from the live screener.

Collect only the candidates from a precomputed public-price manifest. A known
8-K Item 2.02 is evidence of a results disclosure, not of an earnings surprise.
All prior periods are reused exploratory data, never an independent holdout.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
from bisect import bisect_left, bisect_right
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime, time, timedelta
from math import isfinite
from pathlib import Path
from zoneinfo import ZoneInfo

from config import SETTINGS
from data_provider import UniverseProvider
from momentum.data import write_json
from providers.sec_fundamentals import SECFundamentalProvider
from utils.rate_limiter import RateLimiter

ET = ZoneInfo('America/New_York')
LOOKBACK_SESSIONS = 3
GROWTH_MIN = .20
REVENUE_TAGS = ('RevenueFromContractWithCustomerExcludingAssessedTax', 'Revenues', 'SalesRevenueNet')
INCOME_TAG = 'NetIncomeLoss'
DEFAULT_MANIFEST = 'work/research/earnings-candidate-manifest.json'
DEFAULT_EVENTS = 'work/research/earnings-sec-events.json'
DEFAULT_CACHE = 'work/research/monthly-prices/2020-10-07_2026-12-30'


def manifest_hash(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def filing_rows(columns):
    """Parse SEC column arrays; fail rather than claim no event on bad data."""
    fields = ('accessionNumber', 'filingDate', 'form', 'items')
    lists = [columns.get(k) for k in fields]
    if not all(isinstance(x, list) for x in lists) or len({len(x) for x in lists}) != 1:
        raise ValueError('Incomplete SEC filing columns')
    accepted = columns.get('acceptanceDateTime')
    if not isinstance(accepted, list) or len(accepted) != len(lists[0]):
        accepted = [None] * len(lists[0])
    for accession, filed, form, items, timestamp in zip(*lists, accepted):
        if form != '8-K' or '2.02' not in re.findall(r'\b\d\.\d{2}\b', str(items)):
            continue
        if not isinstance(accession, str) or not re.fullmatch(r'\d{10}-\d{2}-\d{6}', accession):
            raise ValueError('Invalid earnings filing accession')
        date.fromisoformat(filed)
        yield {'accession': accession, 'filed': filed, 'accepted': timestamp if isinstance(timestamp, str) else None}


def first_full_session(event, sessions):
    """First full regular session following availability; date-only is lagged."""
    filed = date.fromisoformat(event['filed'])
    try:
        stamp = datetime.fromisoformat(str(event.get('accepted')).replace('Z', '+00:00'))
        if stamp.tzinfo is None:
            raise ValueError('unknown timezone')
        local = stamp.astimezone(ET)
        day = local.date().isoformat()
        # A contradictory filing date is resolved conservatively.
        if filed > local.date() + timedelta(days=4):
            raise ValueError('contradictory acceptance date')
        index = bisect_left(sessions, day) if local.time() < time(9, 30) else bisect_right(sessions, day)
    except (ValueError, TypeError, OverflowError):
        index = bisect_right(sessions, filed.isoformat())
    return index if index < len(sessions) else None


def matching_events(events, dates, sessions):
    indices = {d: i for i, d in enumerate(sessions)}
    by_first_session = defaultdict(list)
    for event in events:
        pos = first_full_session(event, sessions)
        if pos is not None:
            by_first_session[pos].append(event)
    matches = {}
    for signal in dates:
        pos = indices[signal]
        found = [(i, event) for i in range(max(0, pos - LOOKBACK_SESSIONS), pos + 1) for event in by_first_session.get(i, [])]
        if found:
            i, event = max(found, key=lambda item: (item[0], item[1]['filed'], item[1]['accession']))
            matches[signal] = {**event, 'first_session': sessions[i], 'sessions_after': pos - i}
    return matches


def quarter_records(facts, tag):
    """Only direct quarterly US-GAAP USD facts from original 10-Q accessions."""
    records = facts.get(tag, {}).get('units', {}).get('USD', [])
    result = defaultdict(set)
    for row in records:
        if row.get('form') != '10-Q' or row.get('fp') not in ('Q1', 'Q2', 'Q3'):
            continue
        try:
            start, end, filed = (date.fromisoformat(row[x]) for x in ('start', 'end', 'filed'))
            val = row['val']
            accession = row['accn']
            if (75 <= (end - start).days <= 110 and end <= filed and isinstance(val, (int, float))
                    and not isinstance(val, bool) and isfinite(val) and re.fullmatch(r'\d{10}-\d{2}-\d{6}', accession)):
                result[(accession, filed, start, end)].add(float(val))
        except (ValueError, TypeError, KeyError):
            continue
    return {k: next(iter(v)) for k, v in result.items() if len(v) == 1}


def growth_reports(payload):
    """Current and prior-year comparative quarter in the *same* 10-Q filing.

    Avoid YTD/annual, negative-base percentage artifacts and future restatements.
    Only the as-filed accession is considered. No Q4 inferred from annual less YTD.
    """
    facts = payload.get('facts', {}).get('us-gaap', {})
    net = quarter_records(facts, INCOME_TAG)
    out = {}
    for tag in REVENUE_TAGS:
        revenue = quarter_records(facts, tag)
        shared = set(revenue) & set(net)
        groups = defaultdict(list)
        for key in shared:
            groups[key[:2]].append(key)
        for (accession, filed), keys in groups.items():
            # If the current filing has multiple possible recent period facts,
            # take the latest end; reject ambiguous durations/contexts.
            latest = max(key[3] for key in keys)
            current = [k for k in keys if k[3] == latest]
            if len(current) != 1 or not 0 <= (filed - latest).days <= 100:
                continue
            cur = current[0]
            prev = [k for k in keys if 350 <= (cur[3] - k[3]).days <= 380 and 350 <= (cur[2] - k[2]).days <= 380]
            if len(prev) != 1:
                continue
            prior = prev[0]
            if not all(v > 0 for v in (revenue[cur], revenue[prior], net[cur], net[prior])):
                continue
            out.setdefault((accession, filed), {'accession': accession, 'filed': filed.isoformat(),
                                               'quarter_end': latest.isoformat(), 'revenue_tag': tag,
                                               'revenue_growth': revenue[cur] / revenue[prior] - 1,
                                               'net_income_growth': net[cur] / net[prior] - 1})
    return list(out.values())


def growth_for_event(reports, event, signal):
    # The 10-Q date has no acceptance time here, so strictly before signal day.
    # Require the current-quarter report dated on/after the event, not old news.
    candidates = [r for r in reports if event['filed'] <= r['filed'] < signal
                  and 0 <= (date.fromisoformat(event['filed']) - date.fromisoformat(r['quarter_end'])).days <= 100]
    return min(candidates, key=lambda r: (r['filed'], r['accession'])) if candidates else None


def collect_group(cik, symbols, manifest, limiter, *, ttl=7 * 86400):
    provider = SECFundamentalProvider(limiter=limiter)
    get = lambda url, key: provider._get_json(url, key, ttl)
    start = min(d for t in symbols for d in manifest['signals'][t])
    end = max(d for t in symbols for d in manifest['signals'][t])
    since = (date.fromisoformat(start) - timedelta(days=15)).isoformat()
    root = 'https://data.sec.gov/submissions/'
    payload = get(root + f'CIK{cik}.json', 'earnings-submissions:' + cik)
    filings = payload['filings']
    events = {e['accession']: e for e in filing_rows(filings['recent'])}
    for archive in filings.get('files', []):
        if archive['filingTo'] < since or archive['filingFrom'] > end:
            continue
        name = archive['name']
        if not re.fullmatch(r'CIK\d{10}-submissions-\d+\.json', name):
            raise ValueError('Unexpected SEC archive name')
        old = get(root + name, 'earnings-archive:' + name)
        events.update({e['accession']: e for e in filing_rows(old)})
    matches = {t: matching_events(events.values(), manifest['signals'][t], manifest['sessions']) for t in symbols}
    growth_status = 'not_needed'
    if any(matches.values()):
        try:
            facts = get(f'https://data.sec.gov/api/xbrl/companyfacts/CIK{cik}.json', 'earnings-facts:' + cik)
            reports = growth_reports(facts)
            growth_status = 'checked'
            for rows in matches.values():
                for signal, event in rows.items():
                    event['growth'] = growth_for_event(reports, event, signal)
        except Exception as exc:
            growth_status = 'unavailable:' + type(exc).__name__
    return matches, growth_status


def collect(manifest_path, output):
    manifest = json.loads(Path(manifest_path).read_text(encoding='utf8'))
    if not SETTINGS.sec_user_agent or 'example.com' in SETTINGS.sec_user_agent:
        raise RuntimeError('SEC_USER_AGENT must be configured; do not use a placeholder contact')
    limiter = RateLimiter(SETTINGS.sec_requests_per_second)
    provider = SECFundamentalProvider(limiter=limiter)
    mapping = provider._get_json(UniverseProvider.EXCHANGE_URL, 'earnings-ticker-cik', 86400)
    tickers = {m['ticker']: m['cik'] for m in UniverseProvider._from_exchange_file(mapping)}
    groups = defaultdict(list)
    missing = []
    for ticker in sorted(manifest['signals']):
        if ticker in tickers:
            groups[tickers[ticker]].append(ticker)
        else:
            missing.append(ticker)
    report = {'status': 'collecting', 'source': 'SEC submissions and companyfacts', 'manifest_sha256': manifest_hash(manifest_path),
              'current_ticker_mapping': True, 'requested_tickers': len(manifest['signals']), 'unmapped': missing, 'failures': {},
              'checked': [], 'growth_unavailable': [], 'matches': {}}
    with ThreadPoolExecutor(max_workers=4) as pool:
        jobs = {pool.submit(collect_group, cik, symbols, manifest, limiter): symbols for cik, symbols in groups.items()}
        for n, job in enumerate(as_completed(jobs), 1):
            symbols = jobs[job]
            try:
                matches, growth_status = job.result()
                report['checked'].extend(symbols)
                if growth_status.startswith('unavailable'):
                    report['growth_unavailable'].extend(symbols)
                for ticker, rows in matches.items():
                    if rows:
                        report['matches'][ticker] = rows
            except Exception as exc:
                status = getattr(getattr(exc, 'response', None), 'status_code', None)
                for ticker in symbols:
                    report['failures'][ticker] = type(exc).__name__ + (f':{status}' if status else '')
            if n % 100 == 0 or n == len(jobs):
                print(f'SEC registrants processed {n}/{len(jobs)}; checked {len(report["checked"])}', flush=True)
                write_json(output, report)
    report['status'] = 'success' if not (missing or report['failures'] or report['growth_unavailable']) else 'degraded'
    report['matched_signals'] = sum(len(rows) for rows in report['matches'].values())
    write_json(output, report)
    print(f'SEC collection {report["status"]}: {len(report["checked"])}/{report["requested_tickers"]} tickers; {report["matched_signals"]} matched signals', flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--manifest', default=DEFAULT_MANIFEST)
    parser.add_argument('--output', default=DEFAULT_EVENTS)
    args = parser.parse_args()
    collect(args.manifest, args.output)


if __name__ == '__main__':
    main()
