"""Publish the prior-close one-day breakout watchlist."""
import argparse
from datetime import datetime, timezone
import json
from pathlib import Path

from market_calendar import latest_completed_session
from momentum.one_day import run_one_day_backtest
from momentum.earnings_growth import RULE_VERSION, STRATEGY, build_earnings_growth_watchlist
from momentum.company_risk import RISK_VERSION, enrich_watchlist
from momentum.data import US_EXCHANGES, US_UNIVERSE_SCOPE, collect, current_us_universe, write_json

DEFAULT_OUTPUT = 'web/public/data/latest-momentum.json'
SCHEMA_VERSION = 2
# Preserve the legacy public constant used by existing consumers/tests while
# the serialized outer key remains `bollinger` for dashboard compatibility.
BOLLINGER_VERSION = RULE_VERSION


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', default=DEFAULT_OUTPUT)
    parser.add_argument('--cache', default='work/momentum/daily-prices')
    parser.add_argument('--skip-unchanged', action='store_true')
    parser.add_argument('--backtest-one-day', action='store_true', help='Write a walk-forward research report from the collected daily bars')
    parser.add_argument('--backtest-output', default='work/research/one-day-backtest.json')
    args = parser.parse_args()
    reference = latest_completed_session()
    path = Path(args.output)
    if args.skip_unchanged and path.exists():
        current = json.loads(path.read_text())
        watchlist = current.get('bollinger', {})
        if (current.get('schema_version') == SCHEMA_VERSION
                and current.get('data_date') == str(reference)
                and current.get('universe_scope', {}).get('id') == US_UNIVERSE_SCOPE
                and watchlist.get('version') == RULE_VERSION
                and watchlist.get('strategy') == STRATEGY
                and watchlist.get('risk_version') == RISK_VERSION
                and watchlist.get('status') in ('success', 'degraded')
                and not args.backtest_one_day):
            print('Already published the one-day watchlist for this session; skipped.')
            return

    members = current_us_universe()
    listing_checked_at = datetime.now(timezone.utc).isoformat()
    prices, errors = collect(members, reference, args.cache)
    watchlist = build_earnings_growth_watchlist(prices, members, reference, price_errors=bool(errors))
    enrich_watchlist(watchlist, reference, datetime.now(timezone.utc))
    watchlist['risk_version'] = RISK_VERSION
    if watchlist['status'] == 'unavailable':
        errors.insert(0, {'error': '실적 성장 스크리너에 필요한 기준일 가격 또는 SEC 공시 확인 불가'})
    if args.backtest_one_day:
        report = run_one_day_backtest(prices, members, reference)
        write_json(args.backtest_output, report)
        print(f"One-day backtest status: {report.get('status')} ({args.backtest_output})")
    write_json(path, {
        'schema_version': SCHEMA_VERSION,
        'data_date': str(reference),
        'generated_at': datetime.now(timezone.utc).isoformat(),
        'status': watchlist['status'],
        'universe_count': len(members),
        'universe_scope': {
            'id': US_UNIVERSE_SCOPE,
            'exchanges': list(US_EXCHANGES),
            'limited': False,
            'exchange_counts': {
                exchange: sum(member['exchange'] == exchange for member in members)
                for exchange in US_EXCHANGES
            },
            'listing_checked_at': listing_checked_at,
        },
        'scan_complete': watchlist['status'] in ('success', 'degraded'),
        'bollinger': watchlist,
        'diagnostics': errors,
    })


if __name__ == '__main__':
    main()
