from datetime import date, datetime, timezone

from momentum import company_risk as risk


def test_halt_feed_distinguishes_active_resumed_and_stale():
    import pytest

    now = datetime(2026, 12, 7, 15, tzinfo=timezone.utc)
    xml = b'''<rss xmlns:n="http://www.nasdaqtrader.com/"><channel>
    <title>NASDAQTrader.com</title><pubDate>Mon, 07 Dec 2026 14:59:00 GMT</pubDate>
    <item><n:IssueSymbol>ABC</n:IssueSymbol><n:HaltDate>12/07/2026</n:HaltDate><n:ReasonCode>H11</n:ReasonCode></item>
    <item><n:IssueSymbol>XYZ</n:IssueSymbol><n:HaltDate>12/07/2026</n:HaltDate>
    <n:ResumptionDate>12/07/2026</n:ResumptionDate><n:ResumptionTradeTime>09:50:00</n:ResumptionTradeTime></item>
    </channel></rss>'''
    assert list(risk.active_halts(xml, now)) == ['ABC']
    with pytest.raises(ValueError, match='Stale'):
        risk.active_halts(xml, now.replace(hour=17))


def test_company_metadata_distinguishes_exclusion_warning_and_unavailable(monkeypatch):
    today = date(2026, 12, 7)
    reference = date(2026, 12, 4)
    submissions = {'filings': {'recent': {
        'accessionNumber': ['0000000012-26-000001'],
        'filingDate': ['2026-12-01'], 'form': ['8-K'], 'items': ['3.02'], 'reportDate': ['2026-12-01'],
    }}}
    facts = {'facts': {'dei': {'EntityCommonStockSharesOutstanding': {'units': {'shares': [
        {'filed': '2026-12-03', 'end': '2026-11-01', 'val': 5_000_000},
        {'filed': '2026-12-05', 'end': '2026-11-30', 'val': 8_000_000},
    ]}}}}}

    class Provider:
        def _get_json(self, url, *_):
            return submissions if 'submissions' in url else facts

    monkeypatch.setattr(risk, 'upcoming_earnings', lambda *_: None)
    warning = risk.review_company(Provider(), '0000000012', 'ABC', 100, reference, today, None)
    assert not warning['blocked']
    assert warning['market_cap'] == 500_000_000
    assert warning['filings_checked'] and not warning['fundamentals_checked']
    assert warning['alerts'][0]['message'].startswith('미등록 주식')
    submissions['filings']['recent']['items'] = ['1.03']
    assert risk.review_company(Provider(), '0000000012', 'ABC', 100, reference, today, None)['blocked']
    missing = risk.review_company(Provider(), None, 'ABC', 100, reference, today, None)
    assert not missing['filings_checked'] and missing['market_cap'] is None


def test_watchlist_keeps_unknown_candidates_and_records_confirmed_exclusions(monkeypatch):
    class Provider:
        cache = object()
        limiter = object()

        def __init__(self, **_):
            pass

        def _get_json(self, *_):
            raise RuntimeError('directory unavailable')

    class HaltResponse:
        content = b'feed'

        def raise_for_status(self):
            pass

    reason = {'date': '2026-12-07', 'message': '거래정지', 'url': risk.HALTS_URL}
    monkeypatch.setattr(risk, 'SECFundamentalProvider', Provider)
    monkeypatch.setattr(risk.requests, 'get', lambda *_, **__: HaltResponse())
    monkeypatch.setattr(risk, 'active_halts', lambda *_: {'HALTED': reason})
    monkeypatch.setattr(risk, 'upcoming_earnings', lambda *_: None)
    rows = [{'ticker': 'HALTED', 'close': 20}, {'ticker': 'UNKNOWN', 'close': 30}]
    watchlist = {'rebound': rows, 'inside_breakout': rows[:1]}
    risk.enrich_watchlist(watchlist, date(2026, 12, 4), datetime(2026, 12, 7, tzinfo=timezone.utc))
    assert watchlist['excluded'] == [{'ticker': 'HALTED', 'reason': reason}]
    assert watchlist['inside_breakout'] == []
    assert watchlist['rebound'][0]['ticker'] == 'UNKNOWN'
    assert not watchlist['rebound'][0]['company_risk']['filings_checked']
