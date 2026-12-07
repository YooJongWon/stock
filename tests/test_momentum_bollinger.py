import numpy as np
import pandas as pd

from momentum.bollinger import build_bollinger_watchlist


def test_bollinger_identifies_completed_session_setups_and_excludes_missing_sessions():
    dates = pd.bdate_range('2025-01-01', periods=281).date
    reference = dates[-2]
    x = np.arange(len(dates))

    def bars(close):
        return pd.DataFrame({
            'Open': close, 'Close': close, 'Low': close - .1, 'High': close + .1, 'Volume': 1_000_000,
        }, index=dates)

    rebound = bars(100 + .04 * x + np.cos(x / 2) * 2)
    rebound.loc[dates[-3], ['Close', 'Low', 'High']] = [98.5, 98.0, 106.0]
    rebound.loc[reference, ['Close', 'Low', 'High']] = [99.0, 98.98, 106.0]
    breakout = bars(88 + .04 * x + np.cos(x) * 2)
    # Prior volume is concentrated between $100 and $101.
    profile_dates = dates[-21:-3]
    breakout.loc[profile_dates, ['Low', 'High']] = [99.9, 101.1]
    breakout.loc[profile_dates, 'Close'] = 100.25
    breakout.loc[profile_dates, 'Open'] = 100.25
    breakout.loc[dates[-3], ['Open', 'Close', 'Low', 'High']] = [100.3, 100.3, 90.0, 110.0]
    breakout.loc[reference, ['Open', 'Close', 'Low', 'High']] = [100.3, 101.8, 100.2, 102.0]
    # Preserve room above the close while the volume profile comes from the prior bars.
    breakout.loc[dates[-10], ['Open', 'Close', 'Low', 'High', 'Volume']] = [105.0, 105.0, 104.9, 105.1, 100_000]
    wick = breakout.copy()
    wick.loc[reference, 'Close'] = 100.4
    gap = breakout.copy()
    gap.loc[reference, ['Open', 'Low']] = [101.75, 101.70]
    outside = breakout.copy()
    outside.loc[reference, ['Close', 'High']] = [106.0, 106.1]
    prices = {
        'SPY': rebound,
        'BOUNCE': rebound,
        'CROSS': breakout,
        'WICK': wick,
        'GAP': gap,
        'OUTSIDE': outside,
        'MISSING': breakout.drop(index=dates[-40]),
        'ILLIQUID': breakout.assign(Volume=100),
    }
    members = [{'ticker': ticker} for ticker in ('BOUNCE', 'CROSS', 'WICK', 'GAP', 'OUTSIDE', 'MISSING', 'ILLIQUID')]

    result = build_bollinger_watchlist(prices, members, reference)

    assert result['status'] == 'degraded'
    assert (result['checked'], result['missing']) == (6, 1)
    assert [row['ticker'] for row in result['rebound']] == ['BOUNCE']
    assert [row['ticker'] for row in result['inside_breakout']] == ['CROSS']
    assert result['rebound'][0]['close'] == 99.0
    assert result['rebound'][0]['reward_risk'] >= 1.5
    crossed = result['inside_breakout'][0]
    assert 100.3 <= crossed['crossed_zone']['upper'] < crossed['close'] < crossed['upper']
    assert crossed['upper_room'] > 0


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
