"""Daily chart setups to review during the next US trading session."""
from math import isfinite

from momentum.features import session_windows

from momentum.volume_profile import PROFILE_DAYS, short_term_profile

VERSION = 2
LOOKBACK = 80  # SMA20, current BandWidth, and 60 prior BandWidth values.
MAX_PER_SETUP = 20


def build_bollinger_watchlist(prices, members, reference, *, price_errors=False):
    result = {
        'version': VERSION, 'status': 'unavailable', 'checked': 0,
        'missing': 0, 'universe': len(members),
        'rebound': [], 'breakout': [],
    }
    spy = prices.get('SPY')
    if spy is None:
        return result
    spy = spy.loc[spy.index <= reference]
    if spy.empty or spy.index[-1] != reference:
        return result

    for member in members:
        ticker = member['ticker']
        bars = prices.get(ticker)
        if bars is None:
            result['missing'] += 1
            continue
        bars = bars.loc[bars.index <= reference].tail(LOOKBACK)
        if len(bars) < LOOKBACK or bars.index[-1] != reference or not session_windows(bars, spy, lookback=LOOKBACK)[0].iloc[-1]:
            result['missing'] += 1
            continue

        close, volume = bars.Close, bars.Volume
        price = float(close.iloc[-1])
        turnover = float((close * volume).tail(30).mean())
        result['checked'] += 1
        if price < 10 or turnover < 20_000_000 or close.pct_change(5).iloc[-1] >= .10:
            continue

        middle = close.rolling(20).mean()
        deviation = close.rolling(20).std(ddof=0) * 2
        lower, upper = middle - deviation, middle + deviation
        width = (upper - lower) / middle
        low, mid, high = (float(band.iloc[-1]) for band in (lower, middle, upper))
        prior_volume = float(volume.iloc[-21:-1].mean())
        if not prior_volume > 0 or not 0 < low < price < high:
            continue
        rvol = float(volume.iloc[-1]) / prior_volume
        bandwidth = float(width.iloc[-1])
        squeeze = float(width.iloc[-61:-1].quantile(.20))
        if not all(map(isfinite, (rvol, bandwidth, squeeze, turnover))):
            continue

        item = {
            'ticker': ticker, 'name': member.get('name') or ticker, 'exchange': member.get('exchange'),
            'close': price, 'lower': low, 'middle': mid, 'upper': high,
            'rvol': rvol, 'bandwidth': bandwidth, 'dollar_volume30': turnover,
        }
        # Recover from a lower-band test on either of the last two candles.
        floor = float(bars.Low.tail(2).min())
        risk = price - floor
        if ((bars.Low.tail(2) <= lower.tail(2)).any() and close.iloc[-1] > close.iloc[-2]
                and middle.iloc[-1] >= middle.iloc[-6] and low < price < mid
                and risk > 0 and (mid - price) / risk >= 1.5):
            profile = short_term_profile(bars.iloc[-PROFILE_DAYS-1:-1], price, floor, mid)
            result['rebound'].append({
                **item, 'support': floor, 'reward_risk': (mid - price) / risk, 'volume_profile': profile,
            })

        # Wait for a break of both the upper band and the prior 20-session high.
        trigger = max(high, float(bars.High.iloc[-21:-1].max()))
        if (.65 <= (price - low) / (high - low) < 1 and bandwidth <= squeeze
                and middle.iloc[-1] >= middle.iloc[-6] and rvol >= 1
                and trigger / price - 1 <= .04):
            result['breakout'].append({**item, 'trigger': trigger, 'distance': trigger / price - 1})

    result['rebound'].sort(key=lambda row: (
        not (row['volume_profile'] and row['volume_profile']['priority']),
        -row['reward_risk'], -row['dollar_volume30'], row['ticker'],
    ))
    result['breakout'].sort(key=lambda row: (row['distance'], -row['dollar_volume30'], row['ticker']))
    for setup in ('rebound', 'breakout'):
        result[setup] = result[setup][:MAX_PER_SETUP]
    if result['checked']:
        result['status'] = 'degraded' if result['missing'] or price_errors else 'success'
    return result
