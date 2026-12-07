import numpy as np
import pandas as pd

from momentum.bollinger import build_bollinger_watchlist


def test_bollinger_identifies_completed_session_setups_and_excludes_missing_sessions():
    dates = pd.bdate_range('2025-01-01', periods=81).date
    reference = dates[-2]
    x = np.arange(len(dates))

    def bars(close):
        return pd.DataFrame({
            'Close': close, 'Low': close - .1, 'High': close + .1, 'Volume': 1_000_000,
        }, index=dates)

    rebound = bars(100 + .04 * x + np.cos(x / 2) * 2)
    rebound.loc[dates[-3], ['Close', 'Low', 'High']] = [98.5, 98.0, 106.0]
    rebound.loc[reference, ['Close', 'Low', 'High']] = [99.0, 98.98, 106.0]
    breakout = bars(100 + np.sin(x) * np.where(x < 57, 5, .8))
    breakout.loc[reference, ['Close', 'Low', 'High']] = [100.5, 100.4, 100.6]
    prices = {
        'SPY': rebound,
        'BOUNCE': rebound,
        'SQUEEZE': breakout,
        'MISSING': breakout.drop(index=dates[5]),
        'ILLIQUID': breakout.assign(Volume=100),
    }
    members = [{'ticker': ticker} for ticker in ('BOUNCE', 'SQUEEZE', 'MISSING', 'ILLIQUID')]

    result = build_bollinger_watchlist(prices, members, reference)

    assert result['status'] == 'degraded'
    assert (result['checked'], result['missing']) == (3, 1)
    assert [row['ticker'] for row in result['rebound']] == ['BOUNCE']
    assert [row['ticker'] for row in result['breakout']] == ['SQUEEZE']
    assert result['rebound'][0]['close'] == 99.0
    assert result['rebound'][0]['reward_risk'] >= 1.5
    assert result['breakout'][0]['trigger'] >= result['breakout'][0]['upper']
