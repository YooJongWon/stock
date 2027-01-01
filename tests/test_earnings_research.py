from momentum.earnings_research import filing_rows, first_full_session, matching_events, growth_reports, growth_for_event


SESSIONS = ['2026-01-02', '2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08', '2026-01-09', '2026-01-12']


def event(stamp, filed='2026-01-05'):
    return {'accession': '0000000001-26-000001', 'filed': filed, 'accepted': stamp}


def test_earnings_disclosure_time_is_conservative():
    assert first_full_session(event('2026-01-05T14:00:00Z'), SESSIONS) == 1  # 09:00 ET
    assert first_full_session(event('2026-01-05T14:30:00Z'), SESSIONS) == 2
    assert first_full_session(event('2026-01-05T21:01:00Z'), SESSIONS) == 2
    assert first_full_session(event(None), SESSIONS) == 2
    assert first_full_session(event('2026-01-05T08:00:00'), SESSIONS) == 2  # unknown zone
    result = matching_events([event('2026-01-05T21:01:00Z')], SESSIONS, SESSIONS)
    assert list(result) == SESSIONS[2:6]
    assert result['2026-01-06']['sessions_after'] == 0


def test_only_original_item_202_earnings_filings():
    rows = {'accessionNumber': ['0000000001-26-000001'] * 3, 'filingDate': ['2026-01-05'] * 3,
            'form': ['8-K', '8-K/A', '8-K'], 'items': ['2.02,9.01', '2.02', '1.01'],
            'acceptanceDateTime': ['2026-01-05T14:00:00Z'] * 3}
    assert list(filing_rows(rows)) == [event('2026-01-05T14:00:00Z')]


def test_growth_is_same_accession_quarter_and_known_before_signal():
    accn = '0000000001-26-000002'
    def fact(start, end, value, *, accession=accn):
        return {'start': start, 'end': end, 'filed': '2026-01-05', 'val': value,
                'accn': accession, 'form': '10-Q', 'fp': 'Q1'}
    rev = [fact('2025-10-01', '2025-12-31', 150), fact('2024-10-01', '2024-12-31', 100)]
    income = [fact('2025-10-01', '2025-12-31', 30), fact('2024-10-01', '2024-12-31', 20)]
    def payload():
        return {'facts': {'us-gaap': {'Revenues': {'units': {'USD': rev}}, 'NetIncomeLoss': {'units': {'USD': income}}}}}
    reports = growth_reports(payload())
    assert len(reports) == 1 and reports[0]['revenue_growth'] == .5 and reports[0]['net_income_growth'] == .5
    assert growth_for_event(reports, event(None), '2026-01-05') is None
    assert growth_for_event(reports, event(None), '2026-01-06') == reports[0]
    income[1]['accn'] = '0000000001-27-000001'
    assert not growth_reports(payload())
