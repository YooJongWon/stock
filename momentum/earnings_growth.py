"""Experimental daily SEC earnings-growth screen, using the research rule.

The legacy one-day research function remains unchanged. Growth candidates are
selected before the 20-row cap; absent or unverified facts cannot qualify.
"""
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import timedelta
from math import isfinite

import exchange_calendars as xc

from config import SETTINGS
from data_provider import UniverseProvider, _canonical_ticker
from momentum.earnings_research import GROWTH_MIN, collect_group
from momentum.one_day import MAX_CANDIDATES, build_one_day_watchlist
from providers.sec_fundamentals import SECFundamentalProvider
from utils.rate_limiter import RateLimiter

STRATEGY = 'earnings_growth'
RULE_VERSION = 2
STOP_ATR = 1.5
TARGET_R = 2.0
HOLD_SESSIONS = 5
GAP_ATR = .5


def positive_growth(event):
    growth = (event or {}).get('growth') or {}
    return all(isinstance(growth.get(k), (int, float)) and isfinite(growth[k]) and growth[k] >= GROWTH_MIN - 1e-12
               for k in ('revenue_growth', 'net_income_growth'))


def plan(row, event, cik):
    risk = row['atr14'] * STOP_ATR
    close = row['close']
    def filing_url(accession):
        return f'https://www.sec.gov/Archives/edgar/data/{int(cik)}/{accession.replace("-", "")}/{accession}-index.htm'
    return {**row, 'reference_stop': close - risk, 'reference_target': close + TARGET_R * risk,
            'stop_atr': STOP_ATR, 'target_r': TARGET_R, 'max_holding_sessions': HOLD_SESSIONS,
            'entry_min': max(row['prior_high20'], close - GAP_ATR * row['atr14']),
            'entry_max': close + GAP_ATR * row['atr14'],
            'growth': {**event['growth'], 'earnings_filed': event['filed'], 'first_session': event['first_session'],
                       'earnings_url': filing_url(event['accession']), 'financials_url': filing_url(event['growth']['accession'])}}


def build_earnings_growth_watchlist(prices, members, reference, *, price_errors=False):
    result = build_one_day_watchlist(prices, members, reference, price_errors=price_errors, max_candidates=None)
    candidates = result['setups']
    result.update(version=RULE_VERSION, strategy=STRATEGY, setups=[], growth_stats={
        'chart_candidates': len(candidates), 'checked': 0, 'missing': 0, 'earnings_events': 0,
        'growth_known': 0, 'qualified': 0})
    stats = result['growth_stats']
    cal = xc.get_calendar('XNYS')
    sessions = [str(d.date()) for d in cal.sessions_in_range(reference - timedelta(days=25), reference + timedelta(days=30))]
    ref = str(reference)
    if ref in sessions:
        pos = sessions.index(ref)
        result['entry_session'] = sessions[pos + 1]
        result['exit_session'] = sessions[pos + HOLD_SESSIONS]
    if not candidates:
        return result
    if ref not in sessions:
        result['status'] = 'unavailable'
        stats['missing'] = len(candidates)
        return result
    limiter = RateLimiter(SETTINGS.sec_requests_per_second)
    provider = SECFundamentalProvider(limiter=limiter)
    try:
        mapping = provider._get_json(UniverseProvider.EXCHANGE_URL, 'monthly-ticker-directory', 86400)
        ciks = {m['ticker']: m['cik'] for m in UniverseProvider._from_exchange_file(mapping)}
    except Exception:
        result['status'] = 'unavailable'
        stats['missing'] = len(candidates)
        return result
    groups = defaultdict(list)
    for row in candidates:
        ticker = row['ticker']
        cik = ciks.get(_canonical_ticker(ticker))
        if cik:
            groups[cik].append(ticker)
        else:
            stats['missing'] += 1
    manifest = {'sessions': sessions, 'signals': {r['ticker']: [ref] for r in candidates}}
    matched = {}
    with ThreadPoolExecutor(max_workers=4) as pool:
        jobs = {pool.submit(collect_group, cik, tickers, manifest, limiter, ttl=900): (cik, tickers) for cik, tickers in groups.items()}
        for job in as_completed(jobs):
            cik, tickers = jobs[job]
            try:
                rows, status = job.result()
                if status.startswith('unavailable'):
                    stats['missing'] += len(tickers)
                    continue
                stats['checked'] += len(tickers)
                for ticker in tickers:
                    event = rows.get(ticker, {}).get(ref)
                    if event:
                        stats['earnings_events'] += 1
                        if event.get('growth') is not None:
                            stats['growth_known'] += 1
                        if positive_growth(event):
                            matched[ticker] = (event, cik)
            except Exception:
                stats['missing'] += len(tickers)
    # The input is already sorted by RVOL, dollar turnover, then ticker.
    qualified = [plan(row, *matched[row['ticker']]) for row in candidates if row['ticker'] in matched]
    stats['qualified'] = len(qualified)
    result['setups'] = qualified[:MAX_CANDIDATES]
    if stats['missing']:
        result['status'] = 'degraded' if stats['checked'] else 'unavailable'
    return result
