"""Publish a Bollinger Band scan failure without touching monthly results."""
from datetime import datetime, timezone

from market_calendar import latest_completed_session
from momentum.data import write_json
from momentum.screen import DEFAULT_OUTPUT, SCHEMA_VERSION


def record_failure(output=DEFAULT_OUTPUT):
    write_json(output, {
        'schema_version': SCHEMA_VERSION,
        'status': 'failed',
        'data_date': str(latest_completed_session()),
        'generated_at': datetime.now(timezone.utc).isoformat(),
        'scan_complete': False,
        'diagnostics': [{'error': '볼린저밴드 스크리닝 실행 실패. GitHub Actions 실행 로그를 확인하세요.'}],
    })


if __name__ == '__main__':
    record_failure()
