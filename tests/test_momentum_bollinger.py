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


def test_short_term_volume_profile_uses_price_ranges_and_caps_upside_at_resistance():
    from momentum.volume_profile import short_term_profile

    # High-volume concentrations around both the swing low and the next resistance.
    prices = pd.DataFrame({
        'Low': [10, 11, 14, 22] + [11] * 16,
        'High': [10, 12, 15, 22] + [12] * 16,
        'Volume': [1, 10, 180, 1] + [10] * 16,
    })
    profile = short_term_profile(prices, close=12.5, swing_low=11.8, middle=17)
    assert profile['support']['lower'] == 11
    assert profile['support']['upper'] == 12
    assert profile['resistance']['lower'] == 14
    assert profile['target'] == 14
    assert profile['priority']

    blocked = short_term_profile(prices, close=13.5, swing_low=11.8, middle=17)
    assert not blocked['priority']
    assert blocked['reward_risk'] < 1.5
