"""Bounded, current company checks for the published chart shortlist."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import nullcontext
from datetime import date, datetime, time, timedelta
from email.utils import parsedate_to_datetime
from math import isfinite
import re
from threading import Lock
import xml.etree.ElementTree as ET
from zoneinfo import ZoneInfo

import requests
import yfinance as yf

from data_provider import UniverseProvider, _canonical_ticker
from monthly_company_risk import SEC_ERRORS, PERIODIC_FORMS, evidence, filing_rows, financial_signals
from providers.sec_fundamentals import SECFundamentalProvider

RISK_VERSION = 1
HALTS_URL = 'https://www.nasdaqtrader.com/rss.aspx?feed=tradehalts'
ET_ZONE = ZoneInfo('America/New_York')
WARNINGS = {
    '2.04': '채무의 조기 상환 또는 상환 부담 관련 공시',
    '3.01': '상장 요건 미충족 또는 상장폐지 관련 공시',
    '3.02': '미등록 주식 발행 공시 · 희석 가능성 확인',
    '4.02': '기존 재무제표 신뢰성 관련 공시',
    '424B5': '투자설명서 보충 공시 · 자금조달 조건 확인',
}


def active_halts(xml, now):
    channel = ET.fromstring(xml).find('channel')
    if channel is None or channel.findtext('title') != 'NASDAQTrader.com':
        raise ValueError('Unexpected Nasdaq Trader halt feed')
    published = parsedate_to_datetime(channel.findtext('pubDate', ''))
    if not -timedelta(minutes=5) <= now - published <= timedelta(hours=1):
        raise ValueError('Stale Nasdaq Trader halt feed')
    namespace = '{http://www.nasdaqtrader.com/}'
    result = {}
    for item in channel.findall('item'):
        def value(key):
            return (item.findtext(namespace + key) or '').strip()

        symbol = _canonical_ticker(value('IssueSymbol'))
        if not symbol:
            continue
        started = datetime.strptime(value('HaltDate'), '%m/%d/%Y').date()
        resumed = value('ResumptionDate')
        trading_time = value('ResumptionTradeTime')
        if resumed and trading_time:
            resume_date = datetime.strptime(resumed, '%m/%d/%Y').date()
            resume = datetime.combine(resume_date, time.fromisoformat(trading_time), ET_ZONE)
            if resume <= now:
                continue
        result[symbol] = {'date': str(started), 'message': '거래정지 · Nasdaq Trader ' + value('ReasonCode'), 'url': HALTS_URL}
    return result


def market_cap_at(payload, reference, close):
    records = payload.get('facts', {}).get('dei', {}).get('EntityCommonStockSharesOutstanding', {}).get('units', {}).get('shares', [])
    as_of = str(reference)
    first = str(reference - timedelta(days=180))
    eligible = [row for row in records if first <= (row.get('end') or '') <= as_of
                and first <= (row.get('filed') or '') <= as_of
                and not row.get('start') and type(row.get('val')) in (float, int)
                and isfinite(row['val']) and row['val'] > 0]
    if not eligible:
        return None
    latest = max((row['end'], row['filed']) for row in eligible)
    shares = {row['val'] for row in eligible if (row['end'], row['filed']) == latest}
    return close * shares.pop() if len(shares) == 1 else None


def upcoming_earnings(ticker, today):
    calendar = yf.Ticker(ticker).get_calendar()
    values = (calendar or {}).get('Earnings Date') or []
    dates = sorted({value.date() if isinstance(value, datetime) else value
                    for value in values if isinstance(value, date)})
    future = [day for day in dates if day >= today]
    return {'date': str(future[0]), 'through': str(dates[-1]), 'soon': future[0] <= today + timedelta(days=3)} if future else None


def review_company(provider, cik, ticker, close, reference, today, halt):
    alerts = []
    blocking_reason = halt
    filings_checked = fundamentals_checked = False
    cap = None
    if halt:
        alerts.append(halt)
    if cik and not blocking_reason:
        try:
            submissions = provider._get_json(f'https://data.sec.gov/submissions/CIK{cik}.json', f'monthly-submissions:{cik}', 900)
            rows = filing_rows(submissions, str(today))
            filings_checked = True
            for row in rows:
                filed, _, form, items, _ = row
                if filed < str(today - timedelta(days=30)):
                    break
                codes = re.findall(r'\b\d\.\d{2}\b', items or '') if form == '8-K' else [form]
                for code in dict.fromkeys(codes):
                    if code in ('1.03', '25', '25-NSE'):
                        message = '최근 파산·회생 절차 공시' if code == '1.03' else '최근 상장 종료 Form 25 제출'
                        blocking_reason = blocking_reason or evidence(cik, row, message)
                        alerts.append(evidence(cik, row, message))
                    elif code in WARNINGS:
                        alerts.append(evidence(cik, row, WARNINGS[code]))
            periodic = next((row for row in rows if row[2] in PERIODIC_FORMS and row[4]
                             and row[0] >= str(today - timedelta(days=180))), None)
            if periodic and not blocking_reason:
                signals, fundamentals_checked = financial_signals(provider, cik, periodic)
                alerts.extend(item for _, item in signals)
            if not blocking_reason:
                facts = provider._get_json(f'https://data.sec.gov/api/xbrl/companyfacts/CIK{cik}.json', cik, 3600)
                cap = market_cap_at(facts, reference, close)
        except (*SEC_ERRORS, OSError, AttributeError):
            pass
    earnings = None
    if not blocking_reason:
        try:
            earnings = upcoming_earnings(ticker, today)
        except (*SEC_ERRORS, AttributeError, IndexError):
            pass
    return {'blocked': blocking_reason is not None, 'blocking_reason': blocking_reason, 'alerts': alerts[:5], 'market_cap': cap,
            'filings_checked': filings_checked, 'fundamentals_checked': fundamentals_checked, 'earnings': earnings}


def enrich_watchlist(watchlist, reference, now):
    # The active screener publishes only inside_breakout. Keep filtering older
    # snapshots that still include rebound so confirmed company exclusions
    # are applied consistently during migration.
    candidate_keys = [key for key in ('rebound', 'inside_breakout') if key in watchlist]
    candidates = {
        row['ticker']: row
        for key in candidate_keys
        for row in watchlist[key]
    }
    if not candidates:
        return
    provider = SECFundamentalProvider()
    today = now.astimezone(ET_ZONE).date()
    try:
        response = requests.get(HALTS_URL, timeout=8)
        response.raise_for_status()
        halted = active_halts(response.content, now)
        halts_checked = True
    except (requests.RequestException, ValueError, TypeError, ET.ParseError):
        halted, halts_checked = {}, False
    try:
        directory = provider._get_json(UniverseProvider.EXCHANGE_URL, 'monthly-ticker-directory', 86400)
        ciks = {row['ticker']: row['cik'] for row in UniverseProvider._from_exchange_file(directory)}
    except (*SEC_ERRORS, OSError, AttributeError):
        ciks = {}

    locks = {cik: Lock() for ticker in candidates if (cik := ciks.get(_canonical_ticker(ticker)))}

    def assess(row):
        ticker = row['ticker']
        canonical = _canonical_ticker(ticker)
        # Separate HTTP sessions per worker, with a shared SEC rate limiter.
        worker = SECFundamentalProvider(cache=provider.cache, limiter=provider.limiter)
        cik = ciks.get(canonical)
        # Multiple share classes of an issuer can share the same cache file.
        with locks.get(cik, nullcontext()):
            review = review_company(worker, cik, ticker, row['close'], reference, today, halted.get(canonical))
        return ticker, review

    with ThreadPoolExecutor(max_workers=4) as pool:
        reviews = dict(pool.map(assess, candidates.values()))
    watchlist['risk_checked_at'] = now.isoformat()
    watchlist['halts_checked'] = halts_checked
    watchlist['excluded'] = [
        {'ticker': ticker, 'reason': item['blocking_reason']}
        for ticker, item in reviews.items() if item['blocked']
    ]
    for key in candidate_keys:
        watchlist[key] = [
            {**row, 'company_risk': reviews[row['ticker']]}
            for row in watchlist[key] if not reviews[row['ticker']]['blocked']
        ]
