"""Research-only as-filed quarterly SEC growth snapshots for historical monthly ranks."""
import argparse
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date
import hashlib
import json
from math import isfinite
from pathlib import Path
import re

from config import SETTINGS
from data_provider import UniverseProvider, _canonical_ticker
from momentum.earnings_research import REVENUE_TAGS, INCOME_TAG
from providers.sec_fundamentals import SECFundamentalProvider
from utils.rate_limiter import RateLimiter

VERSION = 1
MAX_AGE = 180
MANIFEST = 'research/monthly-sec-manifest.json'
OUTPUT = 'research/monthly-sec-results'


def fact_rows(facts, tag):
    grouped = defaultdict(set)
    for item in facts.get(tag, {}).get('units', {}).get('USD', []):
        try:
            form, acc, fp = (item[k] for k in ('form', 'accn', 'fp'))
            if form not in ('10-Q', '10-K') or not re.fullmatch(r'\d{10}-\d{2}-\d{6}', acc):
                continue
            start, end, filed = (date.fromisoformat(item[k]) for k in ('start', 'end', 'filed'))
            val = item['val']
            if type(val) not in (int, float) or not isfinite(val) or start > end or end > filed:
                continue
            grouped[(acc, filed, form, fp, start, end)].add(float(val))
        except (KeyError, TypeError, ValueError):
            continue
    return {k: v.pop() for k, v in grouped.items() if len(v) == 1}


def comparative_pairs(rev, net, minimum, maximum, allowed):
    groups = defaultdict(list)
    for key in rev.keys() & net.keys():
        if (key[2], key[3]) in allowed and minimum <= (key[5]-key[4]).days <= maximum:
            groups[key[:4]].append(key)
    for (acc, filed, form, fp), keys in groups.items():
        latest = max(k[5] for k in keys)
        current = [k for k in keys if k[5] == latest]
        if len(current) != 1 or not 0 <= (filed-latest).days <= 120:
            continue
        cur = current[0]
        prior = [k for k in keys if 350 <= (cur[5]-k[5]).days <= 380 and 350 <= (cur[4]-k[4]).days <= 380]
        if len(prior) != 1:
            continue
        prev = prior[0]
        yield {'accession': acc, 'filed': filed, 'end': cur[5], 'start': cur[4],
               'prior_end': prev[5], 'prior_start': prev[4], 'revenue': rev[cur], 'prior_revenue': rev[prev],
               'net': net[cur], 'prior_net': net[prev]}


def growth(row, tag, method, supporting=None):
    if not (row['revenue'] > 0 and row['prior_revenue'] > 0):
        return None
    net, prev = row['net'], row['prior_net']
    return {'filed': str(row['filed']), 'end': str(row['end']), 'accession': row['accession'],
            'tag': tag, 'method': method, 'supporting_accession': supporting,
            'revenue_growth': row['revenue']/row['prior_revenue']-1,
            'income_improvement': (net-prev)/row['prior_revenue'],
            'net_income_growth': net/prev-1 if net > 0 and prev > 0 else None}


def quarterly_reports(payload):
    """Same-accession comparable quarters. For Q4 use annual minus matching Q3 YTD.

    Q4 subtraction uses reports actually filed by the annual filing date; a
    restatement across the two original filings cannot be detected reliably.
    """
    facts = payload.get('facts', {}).get('us-gaap', {})
    net = fact_rows(facts, INCOME_TAG)
    result = {}
    q_allowed = {('10-Q', f'Q{i}') for i in range(1, 4)}
    for tag in REVENUE_TAGS:
        rev = fact_rows(facts, tag)
        direct = comparative_pairs(rev, net, 75, 110, q_allowed | {('10-K','FY')})
        for row in direct:
            item = growth(row, tag, 'direct_quarter')
            if item:
                result.setdefault((item['filed'],item['accession'],item['end']), item)
        ytd = list(comparative_pairs(rev, net, 245, 295, {('10-Q','Q3')}))
        for annual in comparative_pairs(rev, net, 350, 380, {('10-K','FY')}):
            matches = [q for q in ytd if q['start'] == annual['start'] and q['prior_start'] == annual['prior_start']
                       and q['filed'] < annual['filed'] and 75 <= (annual['end']-q['end']).days <= 110
                       and 75 <= (annual['prior_end']-q['prior_end']).days <= 110]
            if not matches:
                continue
            q = min(matches,key=lambda x:(x['filed'],x['accession']))
            row = {**annual, **{k:annual[k]-q[k] for k in ('revenue','prior_revenue','net','prior_net')}}
            item = growth(row, tag, 'annual_minus_nine_months', q['accession'])
            if item:
                result.setdefault((item['filed'],item['accession'],item['end']), item)
    return sorted(result.values(),key=lambda x:(x['end'],x['filed'],x['accession']))


def as_of(reports, reference):
    """Date-only data: conservatively exclude filings on ranking date itself."""
    eligible = [r for r in reports if r['filed'] < reference
                and 0 <= (date.fromisoformat(reference)-date.fromisoformat(r['end'])).days <= MAX_AGE]
    if not eligible:
        return None
    # Earliest as-filed report for the most recent available quarter.
    latest = max(r['end'] for r in eligible)
    return min((r for r in eligible if r['end'] == latest),key=lambda r:(r['filed'],r['accession']))


def collect(manifest_path, output):
    path = Path(manifest_path)
    manifest = json.loads(path.read_text(encoding='utf8'))
    dates = defaultdict(list)
    for month in manifest['months']:
        for ticker in month['candidate_pool']:
            dates[ticker].append(month['reference_date'])
    if not SETTINGS.sec_user_agent or 'example.com' in SETTINGS.sec_user_agent:
        raise RuntimeError('Configure SEC_USER_AGENT with a real contact')
    limiter = RateLimiter(SETTINGS.sec_requests_per_second)
    provider = SECFundamentalProvider(limiter=limiter)
    mapping = provider._get_json(UniverseProvider.EXCHANGE_URL, 'monthly-sec-directory', 86400)
    ciks = {m['ticker']: m['cik'] for m in UniverseProvider._from_exchange_file(mapping)}
    groups, missing = defaultdict(list), []
    for ticker in sorted(dates):
        cik = ciks.get(_canonical_ticker(ticker))
        if cik:
            groups[cik].append(ticker)
        else:
            missing.append(ticker)
    def fetch(cik):
        p = SECFundamentalProvider(limiter=limiter)
        payload = p._get_json(f'https://data.sec.gov/api/xbrl/companyfacts/CIK{cik}.json',f'monthly-sec-facts:{cik}',7*86400)
        return quarterly_reports(payload)
    rows = {m['reference_date']: {} for m in manifest['months']}
    failures, checked = {}, []
    with ThreadPoolExecutor(max_workers=4) as pool:
        jobs = {pool.submit(fetch,cik): (cik, tickers) for cik,tickers in groups.items()}
        for n, job in enumerate(as_completed(jobs),1):
            cik, tickers = jobs[job]
            try:
                reports = job.result()
                checked.extend(tickers)
                for t in tickers:
                    for ref in dates[t]:
                        item = as_of(reports,ref)
                        if item:
                            rows[ref][t] = {**item,'cik':int(cik)}
            except Exception as exc:
                code = getattr(getattr(exc,'response',None),'status_code',None)
                for t in tickers:
                    failures[t] = type(exc).__name__ + (f':{code}' if code else '')
            if n % 100 == 0 or n == len(jobs):
                print(f'SEC registrants {n}/{len(jobs)}; successfully checked {len(checked)}',flush=True)
    out = Path(output)
    out.mkdir(parents=True,exist_ok=True)
    def save(name,obj):
        (out/name).write_text(json.dumps(obj,ensure_ascii=False,separators=(',',':'),allow_nan=False)+'\n',encoding='utf8')
    keys = list(rows)
    shards = []
    for i in range(0,len(keys),4):
        name = f'months-{i//4:02d}.json'
        save(name,{k:rows[k] for k in keys[i:i+4]})
        shards.append(name)
    known = sum(map(len,rows.values()))
    count = sum(map(len,dates.values()))
    save('index.json',{'schema_version':VERSION,'manifest_sha256':hashlib.sha256(path.read_bytes()).hexdigest(),
                       'shards':shards,'requested_tickers':len(dates),'checked':sorted(checked),'unmapped':missing,
                       'failures':failures,'candidate_months':count,'known':known,'coverage':known/count,
                       'status':'success' if not failures and not missing and known/count >= .8 else 'degraded'})
    print(f'As-of growth snapshots {known}/{count} ({known/count:.1%})',flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--manifest',default=MANIFEST)
    parser.add_argument('--output',default=OUTPUT)
    args = parser.parse_args()
    collect(args.manifest,args.output)
