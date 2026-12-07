"""Approximate short-term volume at price from completed daily bars."""
import numpy as np

PROFILE_DAYS = 20
PRICE_BINS = 12


def short_term_zones(history):
    """Use the 20 bars before the signal, distributing each day's volume over its range."""
    lows, highs, volume = (history[column].to_numpy(dtype=float) for column in ('Low', 'High', 'Volume'))
    bottom, top = lows.min(), highs.max()
    if not np.isfinite([lows, highs, volume]).all() or top <= bottom or volume.sum() <= 0:
        return [], 0.0

    edges = np.linspace(bottom, top, PRICE_BINS + 1)
    width = edges[1] - edges[0]
    span = highs - lows
    overlap = np.maximum(0, np.minimum(highs[:, None], edges[1:]) - np.maximum(lows[:, None], edges[:-1]))
    distributed = np.divide(overlap, span[:, None], out=np.zeros_like(overlap), where=span[:, None] > 0)
    flat = span == 0
    bins = np.clip(np.searchsorted(edges, lows[flat], side='right') - 1, 0, PRICE_BINS - 1)
    distributed[flat, bins] = 1
    shares = volume @ distributed / volume.sum()

    # Keep the highest-volume quarter of bins, provided each exceeds uniform share.
    ranked = sorted(range(PRICE_BINS), key=lambda i: (-shares[i], i))
    dense = sorted(i for i in ranked[:PRICE_BINS // 4] if shares[i] > 1 / PRICE_BINS)
    zones = []
    for i in dense:
        lower, upper = float(edges[i]), float(edges[i + 1])
        if zones and zones[-1]['upper'] == lower:
            zones[-1]['upper'] = upper
            zones[-1]['volume_share'] += float(shares[i])
        else:
            zones.append({'lower': lower, 'upper': upper, 'volume_share': float(shares[i])})

    return zones, width


def short_term_profile(history, close, swing_low, middle):
    zones, width = short_term_zones(history)
    if width == 0:
        return None
    support = next((zone for zone in reversed(zones)
                    if zone['upper'] <= close and zone['lower'] - width / 2 <= swing_low <= zone['upper'] + width / 2), None)
    resistance = next((zone for zone in zones if zone['upper'] > close), None)
    target = min(middle, max(close, resistance['lower'])) if resistance else middle
    reward_risk = (target - close) / (close - swing_low)
    return {
        'support': support,
        'resistance': resistance,
        'target': target,
        'reward_risk': reward_risk,
        'priority': support is not None and reward_risk >= 1.5,
    }
