from monthly_momentum import select_monthly_candidates


def test_second_stage_excludes_only_severe_or_unavailable_and_keeps_warnings():
    tickers = list("ABCDEFGHIJKLM")
    monthly = {
        "candidate_pool": [{"ticker": ticker, "rank": rank} for rank, ticker in enumerate(tickers, 1)],
        "daily_risk": {"items": {
            ticker: {"status": "normal"} for ticker in tickers
        }},
    }
    monthly["daily_risk"]["items"].update({
        "B": {"status": "severe"},
        "C": {"status": "warning"},
        "D": {"status": "unavailable"},
    })
    company_risk = {"items": {
        ticker: {"status": "observe"} for ticker in tickers
    }}
    company_risk["items"].update({
        "C": {"status": "watch"},
        "E": {"status": "review"},
    })

    result = select_monthly_candidates(monthly, company_risk)

    assert [item["ticker"] for item in result["items"]] == ["A", "C", "F", "G", "H", "I", "J", "K", "L", "M"]
    assert result["risk_screen"]["status"] == "passed"
    assert result["risk_screen"]["excluded"] == [
        {"ticker": "B", "reasons": ["price_severe"]},
        {"ticker": "D", "reasons": ["price_unavailable"]},
        {"ticker": "E", "reasons": ["company_review"]},
    ]
    assert result["risk_screen"]["accepted_warnings"] == [
        {"ticker": "C", "company_status": "watch", "price_status": "warning"}
    ]


def test_second_stage_marks_underfilled_when_pool_has_too_few_acceptable_names():
    monthly = {
        "candidate_pool": [{"ticker": str(index)} for index in range(10)],
        "daily_risk": {"items": {
            **{str(index): {"status": "normal"} for index in range(9)},
            "9": {"status": "severe"},
        }},
    }
    company_risk = {"items": {str(index): {"status": "observe"} for index in range(10)}}

    result = select_monthly_candidates(monthly, company_risk)

    assert len(result["items"]) == 9
    assert result["risk_screen"]["status"] == "underfilled"
