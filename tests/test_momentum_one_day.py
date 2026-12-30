import numpy as np
import pandas as pd

from momentum.one_day import _trade, build_one_day_watchlist


def bars_with_close_breakout(seed=7):
    index = pd.bdate_range('2025-01-02', periods=70)
    rng = np.random.default_rng(seed)
    close = 20 + np.cumsum(rng.normal(0, 0.025, len(index)))
    open_ = close - 0.03
    high = close + 0.15
    low = close - 0.15
    volume = np.full(len(index), 2_000_000.0)
    close[-1] = high[-2] + 0.20
    open_[-1] = close[-1] - 0.10
    high[-1] = close[-1] + 0.08
    low[-1] = close[-1] - 0.35
    volume[-1] = 3_200_000
    return pd.DataFrame({'Open': open_, 'High': high, 'Low': low, 'Close': close, 'Volume': volume}, index=index)


def test_prior_close_breakout_is_published_for_next_session():
    reference = pd.bdate_range('2025-01-02', periods=70)[-1].date()
    prices = {'SPY': bars_with_close_breakout(), 'TEST': bars_with_close_breakout(8)}
    members = [{'ticker': 'TEST', 'name': 'Test Inc', 'exchange': 'NASDAQ'}]

    result = build_one_day_watchlist(prices, members, reference)

    assert result['status'] == 'success'
    assert [row['ticker'] for row in result['setups']] == ['TEST']
    assert result['setups'][0]['reference_stop'] < result['setups'][0]['close'] < result['setups'][0]['reference_target']


def test_daily_bar_that_hits_stop_and_target_uses_stop_first():
    candidate = {
        'entry_open': 100.0, 'atr14': 2.0, 'next_low': 97.0,
        'next_high': 104.0, 'next_close': 102.0, 'target_r': 1.5,
    }

    trade = _trade(candidate, target_r=1.5, slippage_bps=10)

    assert trade['exit_reason'] == 'stop'
    assert trade['net_return'] < -0.02
