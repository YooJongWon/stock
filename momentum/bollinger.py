"""Daily chart setups to review during the next US trading session."""
from math import isfinite

from momentum.volume_profile import PROFILE_DAYS, short_term_profile, short_term_zones

VERSION = 4
LOOKBACK = 80  # Match the completed-session history used in the research.
MA_LOOKBACK = 200
MAX_PER_SETUP = 20


def build_bollinger_watchlist(prices, members, reference, *, price_errors=False):
    result = {
        'version': VERSION, 'status': 'unavailable', 'checked': 0,
        'missing': 0, 'universe': len(members),
        'alignment_history_missing': 0,
        'rebound': [], 'inside_breakout': [],
    }
    spy = prices.get('SPY')
    if spy is None:
        return result
    spy = spy.loc[spy.index <= reference]
    if spy.empty or spy.index[-1] != reference:
        return result

    expected_sessions = spy.index[-LOOKBACK:]
    expected_ma_sessions = spy.index[-MA_LOOKBACK:]
    for member in members:
        ticker = member['ticker']
        bars = prices.get(ticker)
        if bars is None:
            result['missing'] += 1
            continue
        bars = bars.loc[bars.index <= reference]
        ma_history = bars.tail(MA_LOOKBACK)
        bars = bars.tail(LOOKBACK)
        if len(bars) < LOOKBACK or not bars.index.equals(expected_sessions):
            result['missing'] += 1
            continue
        ma_ready = len(ma_history) == MA_LOOKBACK and ma_history.index.equals(expected_ma_sessions)
        if not ma_ready:
            result['alignment_history_missing'] += 1

        close, volume = bars.Close, bars.Volume
        price = float(close.iloc[-1])
        turnover = float((close * volume).tail(30).mean())
        result['checked'] += 1
        if price < 10 or turnover < 20_000_000:
            continue

        middle = close.rolling(20).mean()
        deviation = close.rolling(20).std(ddof=0) * 2
        lower, upper = middle - deviation, middle + deviation
        low, mid, high = (float(band.iloc[-1]) for band in (lower, middle, upper))
        prior_volume = float(volume.iloc[-21:-1].mean())
        if not low < price < high or not isfinite(turnover):
            continue

        item = {
            'ticker': ticker, 'name': member.get('name') or ticker, 'exchange': member.get('exchange'),
            'close': price, 'lower': low, 'middle': mid, 'upper': high,
            'rvol': float(volume.iloc[-1]) / prior_volume if prior_volume > 0 else None,
            'dollar_volume30': turnover,
        }
        # Recover from a lower-band test on either of the last two candles.
        floor = float(bars.Low.tail(2).min())
        risk = price - floor
        history = bars.iloc[-PROFILE_DAYS-1:-1]
        previous = float(close.iloc[-2])
        if (prior_volume > 0 and low > 0 and price / close.iloc[-6] - 1 < .10
                and (bars.Low.tail(2) <= lower.tail(2)).any() and price > previous
                and middle.iloc[-1] >= middle.iloc[-6] and low < price < mid
                and risk > 0 and (mid - price) / risk >= 1.5):
            profile = short_term_profile(history, price, floor, mid)
            result['rebound'].append({
                **item, 'support': floor, 'reward_risk': (mid - price) / risk, 'volume_profile': profile,
            })

        # The completed body must cross the nearest prior resistance. A gap
        # open above the zone, or a wick alone, is not a qualifying breakout.
        # Require the 5/20/200-day simple moving averages to be bullishly aligned.
        opened = float(bars.Open.iloc[-1])
        if ma_ready:
            ma_close = ma_history.Close
            sma5 = float(ma_close.rolling(5).mean().iloc[-1])
            sma20 = float(ma_close.rolling(20).mean().iloc[-1])
            sma200 = float(ma_close.rolling(MA_LOOKBACK).mean().iloc[-1])
            aligned = sma5 > sma20 > sma200
        else:
            sma5 = sma20 = sma200 = float('nan')
            aligned = False
        if aligned and opened < price and previous < price:
            zones, _ = short_term_zones(history)
            resistance = next((zone for zone in zones if zone['upper'] > previous), None)
            if resistance and opened <= resistance['upper'] < price:
                next_zone = next((zone for zone in zones if zone['upper'] > price), None)
                target = min(high, max(price, next_zone['lower'])) if next_zone else high
                result['inside_breakout'].append({
                    **item, 'crossed_zone': resistance, 'upper_room': high / price - 1,
                    'next_resistance': next_zone, 'reference_target': target,
                    'reward_risk': (target - price) / (price - resistance['upper']),
                    'sma5': sma5, 'sma20': sma20, 'sma200': sma200,
                })

    result['rebound'].sort(key=lambda row: (
        not (row['volume_profile'] and row['volume_profile']['priority']),
        -row['reward_risk'], -row['dollar_volume30'], row['ticker'],
    ))
    result['inside_breakout'].sort(key=lambda row: (
        -row['dollar_volume30'], row['ticker'],
    ))
    for setup in ('rebound', 'inside_breakout'):
        result[setup] = result[setup][:MAX_PER_SETUP]
    if result['checked']:
        result['status'] = 'degraded' if result['missing'] or price_errors else 'success'
    return result
