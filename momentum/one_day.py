"""End-of-day breakout candidates and conservative next-session backtests."""
from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime, timezone
from math import isfinite

import numpy as np
import pandas as pd

from indicators import atr, normalize_ohlcv

RULE_VERSION = 1
PRICE_MIN = 10.0
MIN_DOLLAR_VOLUME20 = 30_000_000.0
BREAKOUT_LOOKBACK = 20
RELATIVE_VOLUME_MIN = 1.5
CLOSE_LOCATION_MIN = 0.75
TREND_LOOKBACK = 50
STOP_ATR_MULTIPLE = 1.0
TARGET_R = 1.5
MAX_CANDIDATES = 20


def _features(frame: pd.DataFrame) -> pd.DataFrame:
    bars = normalize_ohlcv(frame)
    close, high, low, volume = bars.Close, bars.High, bars.Low, bars.Volume
    prior_high = high.shift(1).rolling(BREAKOUT_LOOKBACK, min_periods=BREAKOUT_LOOKBACK).max()
    prior_volume = volume.shift(1).rolling(BREAKOUT_LOOKBACK, min_periods=BREAKOUT_LOOKBACK).mean()
    dollar_volume20 = (close * volume).rolling(BREAKOUT_LOOKBACK, min_periods=BREAKOUT_LOOKBACK).mean()
    sma50 = close.rolling(TREND_LOOKBACK, min_periods=TREND_LOOKBACK).mean()
    atr14 = atr(bars, 14)
    session_range = high - low
    close_location = (close - low).div(session_range.where(session_range > 0))
    return pd.DataFrame({
        "close": close,
        "prior_high20": prior_high,
        "rvol20": volume.div(prior_volume.where(prior_volume > 0)),
        "dollar_volume20": dollar_volume20,
        "sma50": sma50,
        "atr14": atr14,
        "close_location": close_location,
        "breakout_pct": close.div(prior_high).sub(1),
        "trend_ok": close > sma50,
    }, index=bars.index)


def _qualifies(row, *, rvol_min=RELATIVE_VOLUME_MIN):
    vals = (row.close, row.prior_high20, row.rvol20, row.dollar_volume20, row.atr14, row.close_location)
    if not all(pd.notna(v) and isfinite(float(v)) for v in vals):
        return False
    return bool(
        row.close >= PRICE_MIN
        and row.dollar_volume20 >= MIN_DOLLAR_VOLUME20
        and row.close > row.prior_high20
        and row.rvol20 >= rvol_min
        and row.close_location >= CLOSE_LOCATION_MIN
        and row.trend_ok
        and row.atr14 > 0
    )


def _candidate(member, row, signal_date):
    close = float(row.close)
    risk = float(row.atr14) * STOP_ATR_MULTIPLE
    return {
        "ticker": member["ticker"],
        "name": member.get("name") or member["ticker"],
        "exchange": member.get("exchange"),
        "signal_date": str(signal_date),
        "close": close,
        "prior_high20": float(row.prior_high20),
        "breakout_pct": float(row.breakout_pct),
        "rvol": float(row.rvol20),
        "close_location": float(row.close_location),
        "dollar_volume20": float(row.dollar_volume20),
        "sma50": float(row.sma50),
        "atr14": float(row.atr14),
        # Reference prices use the signal close. Recalculate from the actual
        # next-session entry if the open differs materially.
        "reference_stop": close - risk,
        "reference_target": close + risk * TARGET_R,
        "stop_atr": STOP_ATR_MULTIPLE,
        "target_r": TARGET_R,
    }


def build_one_day_watchlist(prices, members, reference, *, price_errors=False, max_candidates=MAX_CANDIDATES):
    """Select prior-close breakouts for the next US session."""
    result = {
        "version": RULE_VERSION,
        "status": "unavailable",
        "checked": 0,
        "missing": 0,
        "universe": len(members),
        "setups": [],
    }
    spy = prices.get("SPY")
    if spy is None:
        return result
    spy = normalize_ohlcv(spy, reference)
    if spy.index[-1] != reference:
        return result
    expected = spy.index[-50:]
    for member in members:
        ticker = member["ticker"]
        frame = prices.get(ticker)
        if frame is None:
            result["missing"] += 1
            continue
        try:
            bars = normalize_ohlcv(frame, reference)
        except (ValueError, KeyError):
            result["missing"] += 1
            continue
        if len(bars) < 50 or bars.index[-1] != reference or not bars.index[-50:].equals(expected):
            result["missing"] += 1
            continue
        result["checked"] += 1
        try:
            row = _features(bars).loc[reference]
        except (ValueError, KeyError, IndexError):
            continue
        if _qualifies(row):
            result["setups"].append(_candidate(member, row, reference))
    result["setups"].sort(key=lambda item: (-item["rvol"], -item["dollar_volume20"], item["ticker"]))
    if max_candidates is not None:
        result["setups"] = result["setups"][:max_candidates]
    if result["checked"]:
        result["status"] = "degraded" if result["missing"] or price_errors else "success"
    return result


def _signals(prices, members, sessions, rvol_min):
    candidates = defaultdict(list)
    session_positions = {day: index for index, day in enumerate(sessions)}
    by_ticker = {}
    for member in members:
        ticker = member["ticker"]
        frame = prices.get(ticker)
        if frame is None:
            continue
        try:
            bars = normalize_ohlcv(frame)
            feature = _features(bars)
        except (ValueError, KeyError):
            continue
        by_ticker[ticker] = bars
        valid_dates = feature.index.intersection(sessions)
        for signal_date in valid_dates:
            pos = bars.index.get_indexer([signal_date])[0]
            session_pos = session_positions[signal_date]
            if pos < 0 or pos + 1 >= len(bars) or session_pos + 1 >= len(sessions):
                continue
            next_date = bars.index[pos + 1]
            if next_date != sessions[session_pos + 1]:
                continue
            row = feature.loc[signal_date]
            if not _qualifies(row, rvol_min=rvol_min):
                continue
            candidate = _candidate(member, row, signal_date)
            next_bar = bars.iloc[pos + 1]
            candidate.update({
                "entry_date": next_date,
                "entry_open": float(next_bar.Open),
                "next_high": float(next_bar.High),
                "next_low": float(next_bar.Low),
                "next_close": float(next_bar.Close),
            })
            candidates[signal_date].append(candidate)
    for signal_date in candidates:
        candidates[signal_date].sort(key=lambda row: (-row["rvol"], -row["dollar_volume20"], row["ticker"]))
    return candidates, by_ticker


def _trade(candidate, target_r, slippage_bps):
    entry = candidate["entry_open"]
    risk = candidate["atr14"] * STOP_ATR_MULTIPLE
    if not all(isfinite(v) and v > 0 for v in (entry, risk)):
        return None
    stop = entry - risk
    target = entry + risk * target_r
    low, high = candidate["next_low"], candidate["next_high"]
    # Daily bars don't reveal which level traded first. Take the adverse path.
    if low <= stop:
        exit_price, reason = stop, "stop"
    elif high >= target:
        exit_price, reason = target, "target"
    else:
        exit_price, reason = candidate["next_close"], "close"
    slip = slippage_bps / 10_000
    net_return = (exit_price * (1 - slip)) / (entry * (1 + slip)) - 1
    return {
        **candidate,
        "stop": stop,
        "target": target,
        "exit_price": exit_price,
        "exit_reason": reason,
        "gross_return": exit_price / entry - 1,
        "net_return": net_return,
        "net_r": net_return / (risk / entry),
    }


def _metrics(trades, sessions, slippage_bps):
    all_trades = [_trade(item, item.get("target_r_used", TARGET_R), slippage_bps) for item in trades]
    all_trades = [item for item in all_trades if item]
    if not all_trades:
        return {"trades": 0, "win_rate_pct": None, "expectancy_pct": None, "expectancy_r": None,
                "profit_factor": None, "max_drawdown_pct": None, "annualized_sharpe": None}
    frame = pd.DataFrame(all_trades)
    wins = frame.loc[frame.net_return > 0, "net_return"]
    losses = frame.loc[frame.net_return < 0, "net_return"]
    daily = frame.groupby("entry_date").net_return.mean().reindex(sessions, fill_value=0.0)
    equity = (1 + daily).cumprod()
    drawdown = equity.div(equity.cummax()).sub(1)
    std = float(daily.std(ddof=1))
    return {
        "trades": len(frame),
        "sessions_with_trades": int(frame.entry_date.nunique()),
        "win_rate_pct": round(float((frame.net_return > 0).mean() * 100), 2),
        "expectancy_pct": round(float(frame.net_return.mean() * 100), 3),
        "median_return_pct": round(float(frame.net_return.median() * 100), 3),
        "expectancy_r": round(float(frame.net_r.mean()), 3),
        "profit_factor": round(float(wins.sum() / abs(losses.sum())), 3) if len(losses) else None,
        "target_hit_pct": round(float((frame.exit_reason == "target").mean() * 100), 2),
        "stop_hit_pct": round(float((frame.exit_reason == "stop").mean() * 100), 2),
        "close_exit_pct": round(float((frame.exit_reason == "close").mean() * 100), 2),
        "equal_weight_total_return_pct": round(float((equity.iloc[-1] - 1) * 100), 2),
        "max_drawdown_pct": round(float(drawdown.min() * 100), 2),
        "annualized_sharpe": round(float(daily.mean() / std * np.sqrt(252)), 3) if std > 0 else None,
        "slippage_bps_per_side": slippage_bps,
    }


def run_one_day_backtest(prices, members, reference, *, max_per_day=MAX_CANDIDATES):
    """Walk-forward evaluation using today's universe and daily OHLCV only.

    This is an exploratory backtest, not a survivorship-free performance claim.
    The 70/30 split is chronological; fixed rule variants are reported without
    choosing a winner on the holdout segment.
    """
    spy = prices.get("SPY")
    if spy is None:
        return {"status": "unavailable", "error": "SPY history unavailable"}
    try:
        spy = normalize_ohlcv(spy, reference)
    except (ValueError, KeyError) as exc:
        return {"status": "unavailable", "error": str(exc)}
    sessions = list(spy.index)
    if len(sessions) < 120:
        return {"status": "unavailable", "error": "Fewer than 120 common SPY sessions"}
    split = min(len(sessions) - 30, max(60, int(len(sessions) * 0.7)))
    holdout_start = sessions[split]
    report = {
        "status": "success",
        "rule_version": RULE_VERSION,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "reference_date": str(reference),
        "data_start": str(sessions[0]),
        "data_end": str(sessions[-1]),
        "session_count": len(sessions),
        "universe_size_current_listings": len(members),
        "split": {"development_end": str(sessions[split - 1]), "holdout_start": str(holdout_start), "holdout_fraction": round((len(sessions) - split) / len(sessions), 3)},
        "rules": {
            "signal": "At the completed close: price >= $10; 20-session average dollar volume >= $30M; close above SMA50 and the prior 20-session high; relative volume >= 1.5; close in the top 25% of the day's range.",
            "entry": "Next common US session open; no entry if the next-session bar is missing.",
            "stop": "1.0 x signal-day ATR(14) below next-session open.",
            "target": "1.5R baseline; sensitivity includes 1.0R and 2.0R.",
            "exit": "First stop/target touch, otherwise same-session close; if daily bar spans both levels, stop is assumed first.",
            "portfolio": f"Top {max_per_day} signals by relative volume, then 20-session dollar volume; equal weight per traded signal per session.",
        },
        "limitations": [
            "Universe is the current Nasdaq/NYSE/NYSE American listing set; historical delisted names are absent (survivorship bias).",
            "Daily OHLCV cannot recover intraday level order; ambiguous stop/target bars are counted as stop first.",
            "Yahoo history may be incomplete; split-affected or missing-price symbols can be omitted by the upstream cache.",
            "This research snapshot is not a live execution or personalized trading instruction.",
        ],
        "baseline": {},
        "sensitivity_holdout": [],
    }

    candidates_by_date, _ = _signals(prices, members, sessions, 1.2)

    def make_trades(rvol_min, target_r, start_day, end_day):
        output = []
        for day, rows in candidates_by_date.items():
            if day < start_day or day >= end_day:
                continue
            chosen = [row for row in rows if row["rvol"] >= rvol_min][:max_per_day]
            for row in chosen:
                output.append({**row, "target_r_used": target_r})
        return output

    dev_start, test_end = sessions[50], sessions[-1]
    baseline_dev = make_trades(RELATIVE_VOLUME_MIN, TARGET_R, dev_start, holdout_start)
    baseline_test = make_trades(RELATIVE_VOLUME_MIN, TARGET_R, holdout_start, test_end)
    report["baseline"] = {
        "development": _metrics(baseline_dev, [d for d in sessions if dev_start <= d < holdout_start], 10),
        "holdout": _metrics(baseline_test, [d for d in sessions if holdout_start <= d <= test_end], 10),
        "holdout_stress_cost": _metrics(baseline_test, [d for d in sessions if holdout_start <= d <= test_end], 20),
    }
    for rvol_min in (1.2, 1.5, 2.0):
        for target_r in (1.0, 1.5, 2.0):
            trades = make_trades(rvol_min, target_r, holdout_start, test_end)
            report["sensitivity_holdout"].append({
                "rvol_min": rvol_min,
                "target_r": target_r,
                "metrics_10bps_per_side": _metrics(trades, [d for d in sessions if holdout_start <= d <= test_end], 10),
                "metrics_20bps_per_side": _metrics(trades, [d for d in sessions if holdout_start <= d <= test_end], 20),
            })
    return report
