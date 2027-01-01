from datetime import date

from momentum import earnings_growth as g


def row(ticker):
    return {'ticker': ticker, 'close': 100., 'atr14': 4., 'prior_high20': 99., 'rvol': 2., 'dollar_volume20': 40_000_000.}


def event(revenue=.25, income=.3):
    return {'accession': '0000000001-26-000001', 'filed': '2026-12-29', 'first_session': '2026-12-30',
            'growth': {'accession': '0000000001-26-000002', 'filed': '2026-12-29', 'quarter_end': '2026-09-30',
                       'revenue_growth': revenue, 'net_income_growth': income}}


def test_price_plan_matches_growth_backtest():
    p = g.plan(row('A'), event(), '0000000001')
    assert p['reference_stop'] == 94
    assert p['reference_target'] == 112
    assert p['entry_min'] == 99 and p['entry_max'] == 102
    assert p['max_holding_sessions'] == 5
    assert p['growth']['financials_url'].endswith('0000000001-26-000002-index.htm')
    assert g.positive_growth(event(.20, .20))
    assert not g.positive_growth(event(.19, .30))
    assert not g.positive_growth(None)


def test_filter_before_limit_and_fail_closed(monkeypatch):
    candidates = [row(f'A{i}') for i in range(22)]
    def base(*args, **kwargs):
        assert kwargs['max_candidates'] is None
        return {'version': 1, 'status': 'success', 'checked': 22, 'missing': 0, 'universe': 22, 'setups': candidates}
    monkeypatch.setattr(g, 'build_one_day_watchlist', base)
    monkeypatch.setattr(g.SECFundamentalProvider, '_get_json', lambda *_: {'fields': ['ticker', 'cik'], 'data': [[f'A{i}', i + 1] for i in range(22)]})
    def collect(cik, tickers, manifest, limiter, *, ttl):
        assert ttl == 900
        ticker = tickers[0]
        if ticker == 'A0':
            return {}, 'unavailable:HTTPError'
        if ticker == 'A21':
            return {ticker: {'2026-12-31': event()}}, 'checked'
        return {}, 'not_needed'
    monkeypatch.setattr(g, 'collect_group', collect)
    result = g.build_earnings_growth_watchlist({}, [], date(2026, 12, 31))
    assert result['status'] == 'degraded'
    assert result['strategy'] == 'earnings_growth'
    assert [p['ticker'] for p in result['setups']] == ['A21']
    assert result['growth_stats']['missing'] == 1
    assert result['entry_session'] == '2027-01-04'
    assert result['exit_session'] == '2027-01-08'
