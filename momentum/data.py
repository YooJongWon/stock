"""Current US listings and cached daily OHLCV for the Bollinger Band scan."""
from datetime import date, datetime, timezone, timedelta
from pathlib import Path
import json
import math
import pandas as pd
import yfinance as yf
from data_provider import NasdaqTraderUniverseProvider
from indicators import normalize_ohlcv


def collect(members, end, cache):
    cache = Path(cache)
    cache.mkdir(parents=True, exist_ok=True)
    yf.set_tz_cache_location(str(cache / 'yahoo'))
    prices, errors = {}, []
    warmup = end - timedelta(days=550)
    symbols = list(dict.fromkeys(['SPY'] + [m['ticker'] for m in members]))
    missing = []
    for ticker in symbols:
        path = cache / f'{ticker}.csv'
        failure = cache / f'{ticker}.error.json'
        if failure.exists():
            try:
                previous = json.loads(failure.read_text())
                age = datetime.now(timezone.utc).timestamp() - previous['timestamp']
                if previous['end'] == str(end) and age < 3600:
                    errors.append({'ticker': ticker, 'error': previous['error']})
                    continue
            except (OSError, ValueError, KeyError):
                pass
        try:
            frame = pd.read_csv(path, index_col=0, parse_dates=True)
            frame = normalize_ohlcv(frame, end)
            if frame.index[-1] != end:
                raise ValueError('cached price is stale')
            prices[ticker] = frame
        except (OSError, ValueError):
            missing.append(ticker)
    for offset in range(0, len(missing), 100):
        chunk = missing[offset:offset + 100]
        print(f'OHLCV {offset + 1}..{offset + len(chunk)}/{len(missing)}', flush=True)
        try:
            downloaded = yf.download(chunk, start=str(warmup), end=str(end + timedelta(days=1)), auto_adjust=False, actions=True, group_by='ticker', threads=8, progress=False, timeout=20)
        except Exception as exc:
            errors.extend({'ticker': t, 'error': str(exc)} for t in chunk)
            continue
        for ticker in chunk:
            try:
                raw = downloaded[ticker] if isinstance(downloaded.columns, pd.MultiIndex) else downloaded
                # Splits require a position/share adjustment engine. Never silently model a split as a crash.
                splits = raw.get('Stock Splits', pd.Series(0, index=raw.index))
                if (splits.fillna(0) != 0).any():
                    raise ValueError('stock split in price history; excluded from scan')
                frame = normalize_ohlcv(raw, end)
                if frame.index[-1] != end:
                    raise ValueError(f'stale price: {frame.index[-1]}, expected {end}')
                frame.to_csv(cache / f'{ticker}.csv')
                (cache / f'{ticker}.error.json').unlink(missing_ok=True)
                prices[ticker] = frame
            except Exception as exc:
                errors.append({'ticker': ticker, 'error': str(exc)})
                write_json(cache / f'{ticker}.error.json', {'end': str(end), 'timestamp': datetime.now(timezone.utc).timestamp(), 'error': str(exc)})
    return prices, errors


def write_json(path, payload):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    def clean(value):
        if isinstance(value, dict):
            return {str(k): clean(v) for k, v in value.items()}
        if isinstance(value, (list, tuple)):
            return [clean(v) for v in value]
        if value is pd.NA or value is pd.NaT:
            return None
        if hasattr(value, 'item'):
            return clean(value.item())
        if isinstance(value, (date, datetime)):
            return value.isoformat()
        if isinstance(value, float) and not math.isfinite(value):
            return None
        return value
    content = json.dumps(clean(payload), ensure_ascii=False, indent=2, allow_nan=False)
    temp = path.with_suffix('.tmp')
    temp.write_text(content + '\n', encoding='utf8')
    temp.replace(path)


US_EXCHANGES = ('NASDAQ', 'NYSE', 'NYSE American')
US_UNIVERSE_SCOPE = 'us-common-nasdaq-nyse-american-v1'


def current_us_universe():
    """Return common stocks from the three supported exchange directories."""
    forbidden = (" etn", " etf", "preferred", "warrant", " units", " rights", "beneficial interest", "closed-end", "closed end")
    rows = NasdaqTraderUniverseProvider().get()
    members = [
        row for row in rows
        if row.get('exchange') in US_EXCHANGES
        and not any(term in (' ' + str(row.get('name') or '').lower()) for term in forbidden)
    ]
    if not members:
        raise RuntimeError('No verified NASDAQ/NYSE/NYSE American common stocks in current listing directory')
    return members
