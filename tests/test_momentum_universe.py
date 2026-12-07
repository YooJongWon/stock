import json
import sys

import pandas as pd
from momentum.data import current_us_universe, US_UNIVERSE_SCOPE


def test_current_exchange_universe_is_not_limited_to_200(monkeypatch):
    import momentum.data as data

    members = [{'ticker': f'A{i:03}', 'name': 'Common stock', 'exchange': 'NASDAQ'} for i in range(301)]
    members += [
        {'ticker': 'NY', 'exchange': 'NYSE'},
        {'ticker': 'AM', 'exchange': 'NYSE American'},
        {'ticker': 'ARC', 'exchange': 'NYSE Arca'},
        {'ticker': 'ETN', 'name': 'Index ETN', 'exchange': 'NASDAQ'},
    ]
    monkeypatch.setattr(data.NasdaqTraderUniverseProvider, 'get', lambda self: members)
    result = current_us_universe()
    assert len(result) == 303
    assert {row['exchange'] for row in result} == {'NASDAQ', 'NYSE', 'NYSE American'}
    assert {'ARC', 'ETN'}.isdisjoint({row['ticker'] for row in result})


def test_no_supported_exchange_raises(monkeypatch):
    import pytest

    import momentum.data as data

    monkeypatch.setattr(data.NasdaqTraderUniverseProvider, 'get', lambda self: [{'exchange': 'NYSE Arca'}])
    with pytest.raises(RuntimeError, match='No verified'):
        current_us_universe()


def _bars():
    return pd.DataFrame(
        {'Open': 100., 'High': 101., 'Low': 99., 'Close': 100., 'Volume': 1_000_000.},
        index=pd.bdate_range('2025-01-01', periods=100).date,
    )


def test_daily_scan_replaces_older_snapshot_and_deduplicates_completed_session(monkeypatch, tmp_path):
    import momentum.screen as screen

    prices = _bars()
    end = prices.index[-1]
    output = tmp_path / 'snapshot.json'
    output.write_text(json.dumps({
        'schema_version': screen.SCHEMA_VERSION, 'data_date': str(end),
        'universe_scope': {'id': US_UNIVERSE_SCOPE},
        'bollinger': {'version': screen.BOLLINGER_VERSION - 1, 'status': 'success', 'breakout': []},
    }))
    members = [{'ticker': f'A{i:03}', 'exchange': 'NASDAQ'} for i in range(301)]
    seen = []

    def collect(rows, reference, cache):
        seen.append((len(rows), reference))
        return {'SPY': prices, 'A001': prices}, [{'ticker': 'A000', 'error': 'missing price'}]

    monkeypatch.setattr(screen, 'latest_completed_session', lambda: end)
    monkeypatch.setattr(screen, 'current_us_universe', lambda: members)
    monkeypatch.setattr(screen, 'collect', collect)
    monkeypatch.setattr(screen, 'enrich_watchlist', lambda *_: None)
    monkeypatch.setattr(sys, 'argv', ['screen', '--output', str(output), '--skip-unchanged'])
    screen.main()
    result = json.loads(output.read_text())
    assert seen == [(301, end)]
    assert result['schema_version'] == screen.SCHEMA_VERSION
    assert result['universe_count'] == 301
    assert result['universe_scope']['id'] == US_UNIVERSE_SCOPE
    assert result['universe_scope']['limited'] is False
    assert 'breakout' not in result['bollinger']
    assert result['bollinger']['inside_breakout'] == []
    assert result['status'] == 'degraded'
    assert result['scan_complete'] is True
    assert result['bollinger']['risk_version'] == 1
    screen.main()
    assert seen == [(301, end)]


def test_collector_rejects_splits_and_stale_data_and_caches_failures(tmp_path, monkeypatch):
    import momentum.data as data

    prices = _bars()
    end = prices.index[-1]
    split = prices.assign(**{'Stock Splits': 0.})
    split.loc[split.index[-10], 'Stock Splits'] = 2.
    calls = []

    def download(symbols, **kwargs):
        calls.append(symbols)
        return pd.concat({'SPY': prices, 'SPLIT': split, 'STALE': prices.iloc[:-1]}, axis=1)

    monkeypatch.setattr(data.yf, 'download', download)
    monkeypatch.setattr(data.yf, 'set_tz_cache_location', lambda path: None)
    members = [{'ticker': 'SPLIT'}, {'ticker': 'STALE'}]
    result, errors = data.collect(members, end, tmp_path)
    assert set(result) == {'SPY'}
    assert len(errors) == 2
    assert any('split' in error['error'] for error in errors)
    assert any('stale' in error['error'] for error in errors)
    cached, cached_errors = data.collect(members, end, tmp_path)
    assert set(cached) == {'SPY'}
    assert cached_errors == errors
    assert len(calls) == 1


def test_failed_scan_replaces_bollinger_snapshot_without_touching_monthly_result(tmp_path, monkeypatch):
    import scripts.write_momentum_failure as failure

    monthly = tmp_path / 'latest-results.json'
    monthly.write_text('{"status":"success"}')
    before = monthly.read_bytes()
    snapshot = tmp_path / 'latest-momentum.json'
    snapshot.write_text('{"status":"success","bollinger":{"rebound":[{"ticker":"OLD"}]}}')
    reference = _bars().index[-1]
    monkeypatch.setattr(failure, 'latest_completed_session', lambda: reference)
    failure.record_failure(snapshot)
    result = json.loads(snapshot.read_text())
    assert result['status'] == 'failed'
    assert result['data_date'] == str(reference)
    assert result['scan_complete'] is False
    assert 'bollinger' not in result
    assert monthly.read_bytes() == before
