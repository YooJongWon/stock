from __future__ import annotations

from datetime import timedelta
import logging
import threading
import time

import pandas as pd
import yfinance as yf

from indicators import normalize_ohlcv

LOG = logging.getLogger(__name__)


def _retryable_yahoo_error(error: Exception) -> bool:
    message = str(error).lower()
    return isinstance(error, (TimeoutError, ConnectionError)) or any(
        part in message
        for part in ("429", "too many requests", "rate limit", "temporary service error", "temporarily unavailable", "service unavailable", "timed out", "502", "503", "504")
    )


def _clean_nonpositive_ohlc(raw: pd.DataFrame) -> pd.DataFrame:
    """Drop historical rows with nonpositive or NaN OHLC prices before validation (fixes GMEX)."""
    if raw is None or raw.empty:
        return raw
    price_cols = [c for c in ("Open", "High", "Low", "Close") if c in raw.columns]
    if not price_cols:
        return raw
    mask = pd.Series(True, index=raw.index)
    for col in price_cols:
        series = pd.to_numeric(raw[col], errors="coerce")
        mask &= series.notna() & (series > 0)
    cleaned = raw.loc[mask]
    return cleaned if not cleaned.empty else raw


class YFinanceProvider:
    name = "yfinance"

    def __init__(self, retries=3, history_delay=0.15):
        self.retries = retries
        self.history_delay = history_delay
        self._history_slot_lock = threading.Lock()
        self._next_history_slot = 0.0

    def _wait_for_history_slot(self):
        """Pace concurrent Yahoo requests globally for this provider instance."""
        if not self.history_delay:
            return
        with self._history_slot_lock:
            now = time.monotonic()
            wait = max(0.0, self._next_history_slot - now)
            if wait:
                time.sleep(wait)
            self._next_history_slot = time.monotonic() + self.history_delay

    def history(self, ticker: str, reference_date, period="2y"):
        errors = []
        reference = pd.Timestamp(reference_date)
        candidates = [ticker]
        if "-" in ticker:
            candidates.append(ticker.replace("-", "."))

        for sym in candidates:
            for attempt in range(self.retries + 1):
                try:
                    self._wait_for_history_slot()
                    if attempt:
                        LOG.warning("yfinance retry %d/%d for %s", attempt, self.retries, sym)
                    raw = yf.Ticker(sym).history(
                        period=period,
                        interval="1d",
                        auto_adjust=True,
                        actions=False,
                        timeout=25,
                    )
                    if raw is None or raw.empty:
                        message = "Yahoo Finance returned an empty daily-history frame"
                        errors.append(message)
                        if attempt < self.retries:
                            delay = min(2 ** attempt, 8)
                            LOG.warning("%s for %s; retrying in %ss", message, sym, delay)
                            time.sleep(delay)
                            continue
                        break
                    cleaned = _clean_nonpositive_ohlc(raw)
                    df = normalize_ohlcv(cleaned, reference_date)
                    if df.index[-1] == reference.date():
                        return df

                    errors.append(f"stale daily close: received {df.index[-1]}, expected {reference.date()}")
                    if period == "2y":
                        try:
                            recovered = self._history_by_date(sym, reference)
                            if recovered.index[-1] == reference.date():
                                return recovered
                            errors.append(
                                f"date-range request returned {recovered.index[-1]}, expected {reference.date()}"
                            )
                        except Exception as exc:
                            errors.append(f"date-range request: {type(exc).__name__}: {exc}")
                    break
                except ValueError as exc:
                    errors.append(f"{type(exc).__name__}: {exc}")
                    break
                except Exception as exc:
                    errors.append(f"{type(exc).__name__}: {exc}")
                    if attempt >= self.retries or not _retryable_yahoo_error(exc):
                        break
                    delay = min(2 ** attempt, 8)
                    LOG.warning("yfinance history failure for %s: %s; retrying in %ss", sym, exc, delay)
                    time.sleep(delay)
        raise RuntimeError("yfinance failed: " + " | ".join(errors))

    def _history_by_date(self, symbol, reference):
        # Request a fresh full history so differently adjusted series are never joined.
        self._wait_for_history_slot()
        raw = yf.Ticker(symbol).history(
            start=(reference - pd.DateOffset(years=2)).date().isoformat(),
            end=(reference.date() + timedelta(days=1)).isoformat(),
            interval="1d",
            auto_adjust=True,
            actions=False,
            timeout=25,
        )
        return normalize_ohlcv(_clean_nonpositive_ohlc(raw), reference)

    def instrument_info(self, ticker: str) -> dict:
        """Yahoo quote metadata is advisory; the universe source remains the listing authority."""
        errors = []
        for attempt in range(self.retries + 1):
            try:
                info = yf.Ticker(ticker).get_info()
                if isinstance(info, dict) and info:
                    return info
                errors.append("Yahoo Finance returned an empty instrument-info payload")
            except Exception as exc:
                errors.append(f"{type(exc).__name__}: {exc}")
                if attempt >= self.retries or not _retryable_yahoo_error(exc):
                    break
            if attempt < self.retries:
                delay = min(2 ** attempt, 8)
                LOG.warning("yfinance instrument lookup retry for %s in %ss", ticker, delay)
                time.sleep(delay)
        raise RuntimeError("yfinance instrument-info failed: " + " | ".join(errors))


def is_us_common_equity(info: dict) -> bool:
    if not info or info.get("quoteType") != "EQUITY":
        return False
    code = str(info.get("exchange", "")).upper()
    name = str(info.get("fullExchangeName", "")).upper()
    return code in {"NMS", "NGM", "NCM", "NAS", "NYQ", "NYE", "ASE", "PCX", "BTS"} or any(
        x in name for x in ("NASDAQ", "NEW YORK STOCK EXCHANGE", "NYSE AMERICAN", "NYSE ARCA")
    )
