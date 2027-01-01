from monthly_sec_research import quarterly_reports, as_of


def fact(acc, filed, form, fp, start, end, val):
    return dict(accn=acc, filed=filed, form=form, fp=fp, start=start, end=end, val=val)


def payload(revenues, profits):
    return {'facts':{'us-gaap':{'Revenues':{'units':{'USD':revenues}},'NetIncomeLoss':{'units':{'USD':profits}}}}}


def test_quarter_and_negative_base():
    common = ('0000000001-24-000001','2024-05-10','10-Q','Q1')
    current = (*common,'2024-01-01','2024-03-31')
    previous = (*common,'2023-01-01','2023-03-31')
    reports = quarterly_reports(payload([fact(*current,120),fact(*previous,100)], [fact(*current,5),fact(*previous,-5)]))
    assert len(reports)==1
    assert abs(reports[0]['revenue_growth']-.2)<1e-9
    assert reports[0]['income_improvement']==.1
    assert reports[0]['net_income_growth'] is None
    assert as_of(reports,'2024-05-10') is None
    assert as_of(reports,'2024-05-31')==reports[0]
    assert as_of(reports,'2024-12-31') is None


def test_q4_derived_only_from_matching_original_ytd():
    ytd = ('0000000001-24-000003','2024-11-10','10-Q','Q3')
    fy = ('0000000001-25-000001','2025-02-15','10-K','FY')
    contexts = [(*ytd,'2024-01-01','2024-09-30'),(*ytd,'2023-01-01','2023-09-30'),
                (*fy,'2024-01-01','2024-12-31'),(*fy,'2023-01-01','2023-12-31')]
    p = payload([fact(*c,v) for c,v in zip(contexts,[300,250,450,350])],
                [fact(*c,v) for c,v in zip(contexts,[20,15,50,35])])
    reports = quarterly_reports(p)
    assert len(reports)==1
    assert reports[0]['method']=='annual_minus_nine_months'
    assert reports[0]['supporting_accession']==ytd[0]
    assert reports[0]['revenue_growth']==.5
    assert reports[0]['net_income_growth']==.5
    assert as_of(reports,'2025-01-31') is None
    assert as_of(reports,'2025-02-28')==reports[0]


def test_no_cross_accession_or_ambiguous_values():
    common = ('0000000001-24-000001','2024-05-10','10-Q','Q1')
    current = (*common,'2024-01-01','2024-03-31')
    previous = (*common,'2023-01-01','2023-03-31')
    assert quarterly_reports(payload([fact(*current,120),fact(*current,121),fact(*previous,100)],
                                     [fact(*current,10),fact(*previous,5)])) == []
