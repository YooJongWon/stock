"""Manual research job; never changes the live monthly ranking or portfolio."""
import argparse
from datetime import date, timedelta
from pathlib import Path

import pandas as pd
import yfinance as yf

from indicators import normalize_ohlcv
from market_calendar import latest_completed_session
from momentum.data import current_us_universe, write_json
from monthly_backtest import WEIGHT, run_monthly_backtest
from monthly_momentum import LIST_SIZE


def collect_history(members, start, end, cache):
    """Separate long-horizon cache. Retain valid histories ending before end.

    Yahoo daily prices are generally split-adjusted, without dividend adjustment
    with auto_adjust=False. They are not point-in-time historical listing data.
    """
    cache = Path(cache)
    cache.mkdir(parents=True, exist_ok=True)
    yf.set_tz_cache_location(str(cache / 'yahoo'))
    symbols = sorted({'SPY', *(m['ticker'] for m in members)})
    prices, failures, missing = {}, [], []
    for ticker in symbols:
        path = cache / f'{ticker}.csv'
        try:
            prices[ticker] = normalize_ohlcv(pd.read_csv(path, index_col=0, parse_dates=True))
        except (OSError, ValueError):
            missing.append(ticker)
    for offset in range(0, len(missing), 80):
        chunk = missing[offset:offset + 80]
        print(f'Historical OHLCV {offset + 1}..{offset + len(chunk)}/{len(missing)}', flush=True)
        try:
            data = yf.download(chunk, start=str(start), end=str(end + timedelta(days=1)),
                               auto_adjust=False, group_by='ticker', threads=8, progress=False, timeout=30)
        except Exception as exc:
            failures.extend({'ticker': t, 'error': str(exc)} for t in chunk)
            continue
        for ticker in chunk:
            try:
                raw = data[ticker] if isinstance(data.columns, pd.MultiIndex) else data
                raw = raw.dropna(how='all')
                frame = normalize_ohlcv(raw)
                prices[ticker] = frame
                path = cache / f'{ticker}.csv'
                frame.to_csv(path)
            except (KeyError, ValueError) as exc:
                failures.append({'ticker': ticker, 'error': str(exc)})
    return prices, failures


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--years', type=int, default=5)
    parser.add_argument('--start', type=date.fromisoformat, help='First calendar day of a month')
    parser.add_argument('--end', type=date.fromisoformat, default=latest_completed_session())
    parser.add_argument('--capital', type=float, default=100_000)
    parser.add_argument('--fee-bps', type=float, default=10)
    parser.add_argument('--investment-pct', type=float, default=WEIGHT * LIST_SIZE * 100, help='Total target stock allocation (0 to 100 percent)')
    parser.add_argument('--cache', default='work/research/monthly-prices')
    parser.add_argument('--output', default='work/research/monthly-backtest.json')
    args = parser.parse_args()
    if args.years < 1 or args.years > 15:
        parser.error('--years must be between 1 and 15')
    if not 0 < args.investment_pct <= 100:
        parser.error('--investment-pct must be greater than 0 and at most 100')
    start = args.start or args.end.replace(year=args.end.year - args.years, day=1)
    if start.day != 1 or start > args.end or args.end > latest_completed_session():
        parser.error('start must be a month start and end must be a completed session or earlier')
    warmup = start - timedelta(days=420)
    members = current_us_universe()
    # Exact range in cache key prevents a shorter previous run being reused.
    prices, failures = collect_history(members, warmup, args.end, Path(args.cache) / f'{warmup}_{args.end}')
    report = run_monthly_backtest(prices, members, start, args.end, initial=args.capital, fee_bps=args.fee_bps,
                                  stock_weight=args.investment_pct / 100 / LIST_SIZE)
    report['download_diagnostics'] = failures
    if failures:
        report['status'] = 'degraded'
    write_json(args.output, report)
    print(f"Monthly backtest: {report['status']} ({args.output})")
    for name, result in report['strategies'].items():
        print(f"{name}: return={result['total_return_pct']:.2f}% MDD={result['max_drawdown_pct']:.2f}% CAGR={result['cagr_pct']}")


if __name__ == '__main__':
    main()
