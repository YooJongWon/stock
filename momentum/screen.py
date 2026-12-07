"""Publish the daily Bollinger Band watchlist from completed US sessions."""
import argparse
from datetime import datetime, timezone
import json
from pathlib import Path

from market_calendar import latest_completed_session
from momentum.bollinger import VERSION as BOLLINGER_VERSION, build_bollinger_watchlist
from momentum.company_risk import RISK_VERSION, enrich_watchlist
from momentum.data import US_EXCHANGES, US_UNIVERSE_SCOPE, collect, current_us_universe, write_json

DEFAULT_OUTPUT = 'web/public/data/latest-momentum.json'
SCHEMA_VERSION = 2


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', default=DEFAULT_OUTPUT)
    parser.add_argument('--cache', default='work/momentum/daily-prices')
    parser.add_argument('--skip-unchanged', action='store_true')
    args = parser.parse_args()
    reference = latest_completed_session()
    path = Path(args.output)
    if args.skip_unchanged and path.exists():
        current = json.loads(path.read_text())
        watchlist = current.get('bollinger', {})
        if (current.get('schema_version') == SCHEMA_VERSION
                and current.get('data_date') == str(reference)
                and current.get('universe_scope', {}).get('id') == US_UNIVERSE_SCOPE
                and watchlist.get('version') == BOLLINGER_VERSION
                and watchlist.get('risk_version') == RISK_VERSION
                and watchlist.get('status') in ('success', 'degraded')):
            print('Already published the Bollinger Band watchlist for this session; skipped.')
            return

    members = current_us_universe()
    listing_checked_at = datetime.now(timezone.utc).isoformat()
    prices, errors = collect(members, reference, args.cache)
    watchlist = build_bollinger_watchlist(prices, members, reference, price_errors=bool(errors))
    enrich_watchlist(watchlist, reference, datetime.now(timezone.utc))
    watchlist['risk_version'] = RISK_VERSION
    if watchlist['status'] == 'unavailable':
        errors.insert(0, {'error': '볼린저밴드 계산에 필요한 기준일 가격 또는 연속 80거래일 이력 미확인'})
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
