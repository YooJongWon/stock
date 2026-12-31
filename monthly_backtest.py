"""Price-only monthly momentum walk-forward research (not live trading)."""
from dataclasses import dataclass, field
from math import isfinite

import numpy as np
import pandas as pd

from config import SETTINGS
from monthly_momentum import CANDIDATE_POOL_SIZE, LIST_SIZE, RANKING_RULE_VERSION

WEIGHT = 0.08  # Matches MONTHLY_WEIGHT in web/lib/monthly-allocation.ts.


def rank_candidates(close, volume, i):
    """Same month-end anchors, liquidity and 52-week high as MonthlyMomentum.

    Inputs are aligned to exchange sessions, with NaN for unavailable bars.
    Only data through row i may be used.
    """
    if i < 252:
        return [], 0
    high_window = close.iloc[i - 251:i + 1]
    recent = close.iloc[i - 29:i + 1]
    recent_volume = volume.iloc[i - 29:i + 1]
    anchor, end, latest = close.iloc[i - 252], close.iloc[i - 21], close.iloc[i]
    complete = (high_window.notna().all() & (high_window > 0).all()
                & recent_volume.notna().all() & (recent_volume >= 0).all()
                & (volume.iloc[i - 252] >= 0) & (volume.iloc[i - 21] >= 0)
                & (anchor > 0) & (end > 0))
    eligible = (complete & (latest >= SETTINGS.price_min)
                & ((recent * recent_volume).mean() >= SETTINGS.avg_dollar_volume_min)
                & (latest >= high_window.max() * .95))
    returns = ((end / anchor - 1) * 100)[eligible]
    ranked = sorted(((str(t), float(v)) for t, v in returns.items() if isfinite(v)),
                    key=lambda item: (-item[1], item[0]))
    return [t for t, _ in ranked[:CANDIDATE_POOL_SIZE]], int(complete.sum())


def valid_price(value):
    return isfinite(value) and value > 0


@dataclass
class Portfolio:
    initial: float
    fee: float
    cash: float = field(init=False)
    shares: dict = field(default_factory=dict)
    marks: dict = field(default_factory=dict)
    trades: list = field(default_factory=list)
    missing_marks: int = 0
    blocked_orders: int = 0
    target: float = 0.0

    def __post_init__(self):
        self.cash = self.initial

    def value(self, prices, *, count_missing=False):
        for ticker in self.shares:
            p = prices.get(ticker, np.nan)
            if valid_price(p):
                self.marks[ticker] = float(p)
            elif count_missing:
                self.missing_marks += 1
        return self.cash + sum(q * self.marks[t] for t, q in self.shares.items())

    def adjust(self, desired, prices, day, *, monthly=False, weight=WEIGHT):
        """Trade at observed open; do not invent fills for missing quotes.

        Monthly target is fixed at that open's pre-cost NAV. Between monthly
        resets, only membership changes are traded; surviving shares stay put.
        """
        nav = self.value(prices)
        if monthly:
            self.target = nav * weight
        targets = {t: self.target for t in desired}
        for ticker in list(self.shares):
            p = prices.get(ticker, np.nan)
            if ticker in targets and not monthly:
                continue
            if not valid_price(p):
                self.blocked_orders += 1
                continue
            excess = self.shares[ticker] * p - targets.get(ticker, 0.0)
            if excess > 1e-8:
                self._trade(ticker, -min(self.shares[ticker], excess / p), p, day)
        for ticker in desired:
            if not monthly and ticker in self.shares:
                continue
            if ticker not in self.shares and len(self.shares) >= len(desired):
                # An unavailable exit must not create an extra position.
                self.blocked_orders += 1
                continue
            p = prices.get(ticker, np.nan)
            if not valid_price(p):
                self.blocked_orders += 1
                continue
            gap = self.target - self.shares.get(ticker, 0.0) * p
            amount = min(gap, max(0.0, self.cash / (1 + self.fee)))
            if amount > 1e-8:
                self._trade(ticker, amount / p, p, day)

    def _trade(self, ticker, quantity, price, day):
        notional = quantity * price
        cost = abs(notional) * self.fee
        self.cash -= notional + cost
        remaining = self.shares.get(ticker, 0.0) + quantity
        if remaining <= 1e-10:
            self.shares.pop(ticker, None)
            self.marks.pop(ticker, None)
        else:
            self.shares[ticker] = remaining
            self.marks[ticker] = float(price)
        self.trades.append({"date": str(day), "ticker": ticker, "side": "buy" if quantity > 0 else "sell",
                            "shares": abs(quantity), "price": float(price), "notional": abs(notional), "cost": cost})


def summarize(values, initial, days, portfolio):
    arr = np.asarray([initial, *values], dtype=float)
    drawdown = arr / np.maximum.accumulate(arr) - 1
    months = {}
    for day, value in zip(days, values):
        months[str(day)[:7]] = value
    monthly, last = {}, initial
    for month, value in months.items():
        monthly[month] = (value / last - 1) * 100
        last = value
    years = ((pd.Timestamp(days[-1]) - pd.Timestamp(days[0])).days + 1) / 365.25
    return {"final_value": float(arr[-1]), "total_return_pct": float((arr[-1] / initial - 1) * 100),
            "cagr_pct": float(((arr[-1] / initial) ** (1 / years) - 1) * 100) if years >= 1 else None,
            "max_drawdown_pct": float(drawdown.min() * 100),
            "positive_month_pct": 100 * sum(v > 0 for v in monthly.values()) / len(monthly),
            "monthly_returns_pct": monthly, "trade_count": len(portfolio.trades),
            "transaction_cost": sum(t["cost"] for t in portfolio.trades),
            "missing_close_marks": portfolio.missing_marks, "blocked_orders": portfolio.blocked_orders}


def run_monthly_backtest(prices, members, start, end, *, initial=100_000.0, fee_bps=10.0, stock_weight=WEIGHT, sessions=None):
    """Rank at prior month-end close, execute only at subsequent session open."""
    if not (isfinite(initial) and initial > 0 and isfinite(fee_bps) and 0 <= fee_bps < 10000):
        raise ValueError("invalid initial capital or transaction cost")
    if not (isfinite(stock_weight) and 0 < stock_weight <= 1 / LIST_SIZE):
        raise ValueError("stock weight must be positive and total target allocation cannot exceed 100%")
    start, end = pd.Timestamp(start).date(), pd.Timestamp(end).date()
    if start.day != 1 or start > end:
        raise ValueError("start must be first calendar day of a month and no later than end")
    if sessions is None:
        import exchange_calendars as xc
        from datetime import timedelta
        cal = xc.get_calendar("XNYS")
        sessions = cal.sessions_in_range(start - timedelta(days=420), end).date
    days = sorted({pd.Timestamp(d).date() for d in sessions})
    tickers = sorted(({m['ticker'] for m in members} & prices.keys()) - {'SPY'})
    if 'SPY' not in prices or not tickers:
        raise ValueError("SPY and stock data are required")
    symbols = [*tickers, 'SPY']
    def matrix(column):
        return pd.DataFrame({t: prices[t][column].reindex(days) for t in symbols}, index=days)
    opens, closes, volume = matrix('Open'), matrix('Close'), matrix('Volume')
    stock_close, stock_volume = closes[tickers], volume[tickers]
    fee = fee_bps / 10_000
    matched_allocation = stock_weight * LIST_SIZE
    benchmark_key = 'spy_' + f'{matched_allocation * 100:.6f}'.rstrip('0').rstrip('.').replace('.', '_')
    if benchmark_key == 'spy_100':
        benchmark_key = 'spy_100_matched'
    strategies = {k: Portfolio(initial, fee) for k in ('monthly_only', 'monthly_daily_risk', 'spy_100', benchmark_key)}
    values = {k: [] for k in strategies}
    history, ranking_history, replacements = [], [], []
    pool, desired, peaks, valid = [], [], {}, {}
    active_days = []
    for i, day in enumerate(days):
        if not start <= day <= end:
            continue
        monthly = not active_days or day.month != active_days[-1].month
        if monthly:
            if i < 253:
                raise ValueError("missing 252-session ranking warmup")
            pool, complete = rank_candidates(stock_close, stock_volume, i - 1)
            desired = pool[:LIST_SIZE]
            ranking_history.append({"reference_date": str(days[i-1]), "execution_date": str(day),
                                    "complete_history_count": complete, "candidate_pool": pool, "selected": desired.copy()})
            peaks = {t: opens.iloc[i][t] for t in pool}
            valid = {t: valid_price(p) for t, p in peaks.items()}
        op, cl = opens.iloc[i], closes.iloc[i]
        if monthly:
            strategies['monthly_only'].adjust(pool[:LIST_SIZE], op, day, monthly=True, weight=stock_weight)
        # Daily list was decided strictly from the previous close. On the month
        # open, both strategies begin from the same unfiltered price ranking.
        strategies['monthly_daily_risk'].adjust(desired, op, day, monthly=monthly, weight=stock_weight)
        if not active_days:
            if not valid_price(op['SPY']):
                raise ValueError("SPY opening quote unavailable")
            strategies['spy_100'].adjust(['SPY'], op, day, monthly=True, weight=1.0)
            strategies[benchmark_key].adjust(['SPY'], op, day, monthly=True, weight=matched_allocation)
        for key, portfolio in strategies.items():
            values[key].append(portfolio.value(cl, count_missing=True))
        active_days.append(day)
        history.append({"date": str(day), **{k: v[-1] for k, v in values.items()}})
        # The live monitor measures every reserve from the original monthly
        # open, including subsequent additions; missing data is unavailable.
        next_desired = []
        for t in pool:
            p = cl[t]
            valid[t] = valid[t] and valid_price(p) and valid_price(op[t])
            if not valid[t]:
                continue
            peaks[t] = max(peaks[t], p)
            if round((p / peaks[t] - 1) * 100, 4) > -12:
                next_desired.append(t)
        next_desired = next_desired[:LIST_SIZE]
        # A new monthly ranking supersedes the final day's risk signal.
        if i + 1 < len(days) and days[i+1] <= end and days[i+1].month == day.month and next_desired != desired:
            replacements.append({"signal_date": str(day), "execution_date": str(days[i+1]),
                                 "exited": [t for t in desired if t not in next_desired],
                                 "entered": [t for t in next_desired if t not in desired]})
        desired = next_desired
    if not active_days:
        raise ValueError("no exchange sessions in requested interval")
    return {"schema_version": 1, "ranking_rule_version": RANKING_RULE_VERSION,
            "status": "degraded" if any(p.missing_marks or p.blocked_orders for p in strategies.values()) or any(len(r['selected']) < LIST_SIZE for r in ranking_history) else "success",
            "start": str(active_days[0]), "end": str(active_days[-1]), "initial_capital": initial,
            "assumptions": {"stock_weight": stock_weight, "max_stocks": LIST_SIZE, "fee_bps_per_side": fee_bps,
                            "dividends": False, "sec_point_in_time_filter": False, "cash_yield": 0,
                            "fractional_shares": True, "risk_drawdown_threshold_pct": -12,
                            "universe": "current listings; survivorship bias; not point-in-time",
                            "historical_price": "vendor split-adjusted price/volume may differ from historical raw thresholds",
                            "benchmark": f"SPY buy-and-hold with 100% and {matched_allocation * 100:g}% initial allocation; cash not rebalanced",
                            "monthly_statistics": "includes any partial final month; MDD measured at daily close",
                            "missing_price": "no invented fills; last observed mark; results degraded",
                            "month_end_coverage": "reported, not gated by live 75% universe threshold"},
            "universe_count": len(members), "price_universe_count": len(tickers),
            "strategies": {k: {**summarize(values[k], initial, active_days, p), "trades": p.trades} for k, p in strategies.items()},
            "monthly_rankings": ranking_history, "daily_risk_replacements": replacements, "daily_equity": history}
