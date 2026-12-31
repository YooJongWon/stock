from datetime import date
from math import isclose

import pandas as pd

from monthly_backtest import Portfolio, rank_candidates, run_monthly_backtest


def frame(days, closes, opens=None):
    return pd.DataFrame({'Close': closes, 'Open': closes if opens is None else opens,
                         'Volume': 1_000_000.0}, index=days)


def test_rank_uses_prior_anchors_and_never_future_rows():
    days = list(pd.bdate_range('2024-01-01', periods=254).date)
    close = pd.DataFrame({'A': 100., 'B': 100., 'LOW': 5., 'FAR': 100., 'MISS': 100.}, index=days)
    volume = close * 0 + 1_000_000
    close.loc[days[231], ['A', 'B']] = [150, 140]
    close.loc[days[252], ['A', 'B']] = [200, 200]
    close.loc[days[100], 'FAR'] = 200
    close.loc[days[100], 'MISS'] = float('nan')
    close.loc[days[253], 'B'] = 10000
    assert rank_candidates(close, volume, 252)[0] == ['A', 'B']
    close.loc[days[253], 'A'] = 1
    assert rank_candidates(close, volume, 252)[0] == ['A', 'B']


def test_daily_risk_signal_trades_at_next_open_and_monthly_only_holds():
    days = list(pd.bdate_range('2024-01-01', '2025-01-10').date)
    first, signal, fill = date(2025, 1, 1), date(2025, 1, 2), date(2025, 1, 3)
    names = [f'S{i:02}' for i in range(11)]
    prices = {t: frame(days, 100.0) for t in [*names, 'SPY']}
    prices['S00'].loc[signal, 'Close'] = 87
    prices['S00'].loc[fill, ['Close', 'Open']] = [80, 81]
    report = run_monthly_backtest(prices, [{'ticker': t} for t in names], first, days[-1],
                                  initial=100_000, fee_bps=0, stock_weight=.0625, sessions=days)
    assert report['monthly_rankings'][0]['selected'] == names[:10]
    assert report['daily_risk_replacements'][0] == {
        'signal_date': str(signal), 'execution_date': str(fill), 'exited': ['S00'], 'entered': ['S10']}
    daily = report['strategies']['monthly_daily_risk']['trades']
    sale = next(t for t in daily if t['ticker'] == 'S00' and t['side'] == 'sell')
    assert sale['date'] == str(fill) and sale['price'] == 81
    assert not any(t['side'] == 'sell' for t in report['strategies']['monthly_only']['trades'])
    assert isclose(report['strategies']['spy_100']['total_return_pct'], 0, abs_tol=1e-9)
    higher = run_monthly_backtest(prices, [{'ticker': t} for t in names], first, days[-1],
                                  initial=100_000, fee_bps=0, stock_weight=.08, sessions=days)
    assert higher['assumptions']['stock_weight'] == .08
    assert 'spy_80' in higher['strategies']
    assert isclose(higher['strategies']['monthly_only']['trades'][0]['notional'], 8000)


def test_portfolio_costs_fixed_target_and_missing_exit():
    p = Portfolio(1000, .01)
    p.adjust(['A'], {'A': 10}, date(2025, 1, 2), monthly=True, weight=.0625)
    assert isclose(p.cash, 1000 - 62.5 * 1.01)
    assert isclose(p.shares['A'], 6.25)
    p.adjust(['B'], {'B': 10}, date(2025, 1, 3))
    assert 'A' in p.shares and 'B' not in p.shares
    assert p.blocked_orders == 2
    p.adjust(['B'], {'A': 8, 'B': 10}, date(2025, 1, 6))
    assert 'A' not in p.shares and isclose(p.shares['B'], 6.25)
