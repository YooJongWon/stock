"""Rank monthly price momentum using the screener's already downloaded daily bars."""
from calendar import monthrange
from datetime import date, timedelta
from math import isfinite

from config import SETTINGS
from indicators import normalize_ohlcv

LIST_SIZE = 10
CANDIDATE_POOL_SIZE = 50
TRAILING_HIGH_LENGTH = 252
RANKING_RULE_VERSION = 3
MONTHLY_SELECTION_POLICY = "month_end_only"
MIN_PRICE_COVERAGE_PERCENT = 75
BOOTSTRAP_SOURCE = "existing_momentum_price_cache"


def _month_end_session(calendar, day):
    first = day.replace(day=1)
    last = day.replace(day=monthrange(day.year, day.month)[1])
    return calendar.sessions_in_range(first, last)[-1].date()


def pending_month_end(reference_date, published, *, refresh_bootstrap=True):
    """Select the latest completed month-end not already represented in the report."""
    import exchange_calendars as xc

    ref = date.fromisoformat(str(reference_date)[:10])
    cal = xc.get_calendar("XNYS")
    target = _month_end_session(cal, ref)
    if target > ref:
        target = _month_end_session(cal, ref.replace(day=1) - timedelta(days=1))
    published = published or {}
    published_date = published.get("reference_date", "")
    target_date = target.isoformat()
    if target_date > published_date or (
        target_date == published_date
        and published.get("ranking_rule_version") != RANKING_RULE_VERSION
    ) or (
        refresh_bootstrap and target_date == published_date and published.get("source") == BOOTSTRAP_SOURCE
    ):
        return target
    return None


def rebalance_open(reference_date):
    """Regular session open following the ranking close, serialized in UTC."""
    import exchange_calendars as xc

    cal = xc.get_calendar("XNYS")
    return cal.session_open(cal.next_session(reference_date)).isoformat()


def next_rebalance(reference_date):
    """Preview the next month's ranking close and following regular open."""
    import exchange_calendars as xc

    next_month = reference_date.replace(day=1) + timedelta(days=32)
    ranking_date = _month_end_session(xc.get_calendar("XNYS"), next_month)
    return {"ranking_date": ranking_date.isoformat(), "open_at": rebalance_open(ranking_date)}


def publish_monthly(previous, current):
    """Keep the prior published list for month-over-month comparisons."""
    if not current:
        return previous
    if not previous:
        return current
    if previous["reference_date"] == current["reference_date"]:
        prior = previous.get("previous")
    else:
        prior = {"reference_date": previous["reference_date"], "items": previous["items"]}
    return {**current, "previous": prior} if prior else current


class MonthlyRiskMonitor:
    """Measure the drawdown since the current monthly basket's rebalance open."""

    def __init__(self, reference_date, published):
        self.reference_date = reference_date
        self.published = published or {}
        self.tickers = {item["ticker"] for item in self.published.get("candidate_pool", self.published.get("items", []))}
        self.frames = {}

    def observe(self, member, frame):
        ticker = member["ticker"]
        if ticker in self.tickers:
            self.frames[ticker] = frame

    def result(self, published):
        import exchange_calendars as xc

        if not published:
            return published
        cal = xc.get_calendar("XNYS")
        start = cal.next_session(published["reference_date"])
        sessions = (
            cal.sessions_in_range(start, self.reference_date).date
            if start.date() <= self.reference_date else []
        )
        items = {}
        for item in published.get("candidate_pool", published["items"]):
            ticker = item["ticker"]
            if len(sessions) == 0:
                items[ticker] = {"status": "pending"}
                continue
            try:
                bars = normalize_ohlcv(self.frames[ticker], self.reference_date).reindex(sessions)
                entry = float(bars.Open.iloc[0])
                closes = bars.Close
                if not isfinite(entry) or entry <= 0 or not all(
                    isfinite(close) and close > 0 for close in closes
                ):
                    raise ValueError("incomplete rebalance price history")
            except (KeyError, ValueError):
                items[ticker] = {"status": "unavailable"}
                continue
            peak = max(entry, float(closes.max()))
            close = float(closes.iloc[-1])
            loss = round((close / peak - 1) * 100, 4)
            items[ticker] = {
                "status": "severe" if loss <= -12 else "warning" if loss <= -8 else "normal",
                "drawdown_pct": loss,
                "rebalance_return_pct": round((close / entry - 1) * 100, 4),
            }
        return {**published, "daily_risk": {
            "reference_date": self.reference_date.isoformat(),
            "start_date": start.date().isoformat(),
            "items": items,
        }}


class MonthlyMomentum:
    def __init__(self, reference_date):
        import exchange_calendars as xc

        self.reference_date = reference_date
        cal = xc.get_calendar("XNYS")
        sessions = cal.sessions_in_range(reference_date - timedelta(days=400), reference_date)
        self.start, self.end = sessions[-253].date(), sessions[-22].date()
        self.high_days = list(sessions[-TRAILING_HIGH_LENGTH:].date)
        self.liquidity_days = list(sessions[-30:].date)
        self.ranked = []
        self.complete_count = 0

    def observe(self, member, frame):
        # Use the same 252/21-session anchors as the research. Missing anchor
        # sessions cannot shift the lookback or turn a stale close into a signal.
        bars = normalize_ohlcv(frame, self.reference_date)
        required = bars.reindex([self.start, self.end, *self.liquidity_days])
        if required[["Close", "Volume"]].isna().any().any():
            return
        self.complete_count += 1
        first, last = required.Close.iloc[:2]
        recent = required.iloc[2:]
        dollar_volume = (recent.Close * recent.Volume).mean()
        if recent.Close.iloc[-1] < SETTINGS.price_min or dollar_volume < SETTINGS.avg_dollar_volume_min:
            return
        # Require a complete 252-session closing-price history. The month-end
        # close must be no more than 5% below the trailing 52-week closing high.
        high_closes = bars.reindex(self.high_days).Close
        if high_closes.isna().any():
            return
        latest_close = float(required.Close.iloc[-1])
        high_52w = float(high_closes.max())
        distance_from_high_pct = (high_52w - latest_close) / high_52w * 100
        if distance_from_high_pct > 5:
            return
        change = float((last / first - 1) * 100)
        if isfinite(change):
            self.ranked.append({
                "ticker": member["ticker"],
                "name": member.get("name"),
                "exchange": member.get("exchange"),
                "return_pct": change,
                "high52_distance_pct": round(distance_from_high_pct, 4),
            })

    def result(self):
        if not self.ranked:
            return None
        ranked = sorted(self.ranked, key=lambda item: (-item["return_pct"], item["ticker"]))
        return {
            "reference_date": self.reference_date.isoformat(),
            "ranking_rule_version": RANKING_RULE_VERSION,
            "selection_policy": MONTHLY_SELECTION_POLICY,
            "rebalance_open_at": rebalance_open(self.reference_date),
            "next_rebalance": next_rebalance(self.reference_date),
            "period_start": self.start.isoformat(),
            "period_end": self.end.isoformat(),
            "eligible_count": len(ranked),
            "candidate_pool": ranked[:CANDIDATE_POOL_SIZE],
            "items": ranked[:LIST_SIZE],
        }


def freeze_monthly_selection(monthly):
    """Preserve the published basket; risk checks are informational only.

    A pre-policy snapshot stays unchanged until the next month-end rather than
    introducing an unscheduled migration-day rebalance. Remove stale exclusion
    metadata from the retired daily selection mechanism.
    """
    if not monthly:
        return monthly
    result = dict(monthly)
    result.setdefault("selection_policy", "legacy_frozen")
    result.pop("risk_screen", None)
    return result


def remember_emergency_reviews(monthly):
    """Remember serious company alerts for the current ranking month.

    A later missing/resolved feed must not silently re-enable purchases. This
    is a review/buy-pause, not a sale instruction or a ranking replacement.
    A new month-end ranking starts a new record.
    """
    if not monthly:
        return monthly
    selected = {item["ticker"] for item in monthly["items"]}
    old = monthly.get("emergency_review") or {}
    retained = {t: item for t, item in old.get("items", {}).items() if t in selected} if old.get("reference_date") == monthly["reference_date"] else {}
    company = monthly.get("company_risk") or {}
    for ticker, item in company.get("items", {}).items():
        if ticker in selected and item.get("status") == "review":
            prior = retained.get(ticker, {})
            retained[ticker] = {**item, "first_detected_at": prior.get("first_detected_at") or company.get("checked_at"),
                                "last_detected_at": company.get("checked_at")}
    return {**monthly, "emergency_review": {"reference_date": monthly["reference_date"], "items": retained}}


def select_monthly_candidates(monthly, company_risk):
    """Historical daily-selection rule retained for research/tests, not live publishing."""
    if not monthly:
        return monthly
    pool = monthly.get("candidate_pool") or monthly.get("items", [])
    company_items = (company_risk or {}).get("items", {})
    price_items = (monthly.get("daily_risk") or {}).get("items", {})
    selected, excluded = [], []
    for member in pool:
        ticker = member["ticker"]
        company_status = company_items.get(ticker, {}).get("status", "unavailable")
        price_status = price_items.get(ticker, {}).get("status", "pending")
        reasons = []
        if company_status in {"review", "unavailable"}:
            reasons.append(f"company_{company_status}")
        if price_status in {"severe", "unavailable"}:
            reasons.append(f"price_{price_status}")
        if reasons:
            excluded.append({"ticker": ticker, "reasons": reasons})
            continue
        selected.append(member)
        if len(selected) == LIST_SIZE:
            break
    screened = len(selected) + len(excluded)
    return {
        **monthly,
        "items": selected,
        "risk_screen": {
            "status": "passed" if len(selected) == LIST_SIZE else "underfilled",
            "candidate_pool_size": len(pool),
            "screened_count": screened,
            "selected_count": len(selected),
            "excluded": excluded,
            "accepted_warnings": [
                {"ticker": member["ticker"], "company_status": company_items.get(member["ticker"], {}).get("status", "unavailable"),
                 "price_status": price_items.get(member["ticker"], {}).get("status", "pending")}
                for member in selected
                if company_items.get(member["ticker"], {}).get("status") == "watch"
                or price_items.get(member["ticker"], {}).get("status") == "warning"
            ],
        },
    }

def assess_monthly_ranking(scan, total_count):
    """Return the publishable list and diagnostics for the attempted month-end."""
    ranked = scan.result()
    eligible_count = len(scan.ranked)
    can_publish = (
        total_count > 0
        and scan.complete_count * 100 >= total_count * MIN_PRICE_COVERAGE_PERCENT
        and eligible_count >= LIST_SIZE
    )
    quality = {
        "reference_date": scan.reference_date.isoformat(),
        "total_count": total_count,
        "missing_count": total_count - scan.complete_count,
        "eligible_count": eligible_count,
        "min_coverage_pct": MIN_PRICE_COVERAGE_PERCENT,
        "status": "published" if can_publish else "held",
    }
    return ranked if can_publish else None, quality
