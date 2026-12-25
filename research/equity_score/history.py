"""
Equity X-Ray — per-day cache of slow-moving per-symbol inputs.

What lives here:
    ema20, ema50          from the last ~60 trading days of daily OHLC
    avg_volume_20d        mean of last 20 day volumes
    beta                  slope of the daily-return regression vs NIFTY (60-day window)
    today_delivery_pct    from the latest bhavcopy (cached in institutional_flow)
    median_delivery_pct_20d  stock's own 20-day median
    inst_label            "raised" | "cut" | None (from FII/MF stock lists)

Refresh cadence: once per day, lazily, on the first tick of a new trading date.
Everything is cached in-process with a (symbol, trading_date) key, so the same
symbol doesn't re-fetch within the day. A missing or failed fetch is cached as
None so it won't be retried until the next tick's rate-limit allows.

Reads only from the broker (historical candles) and institutional_flow's already-
cached data. Writes nothing.
"""
from __future__ import annotations

import threading
import time
from datetime import date, datetime, timedelta
from typing import Optional

from core.logger import get_logger

logger = get_logger("research.equity_score.history")

NIFTY_TOKEN = 256265          # NSE spot — matches hardcoded tokens elsewhere in the project
NIFTY_SYMBOL = "NIFTY 50"

_CACHE_TTL_S = 24 * 3600.0    # trading-day boundary handled by (symbol, date) keying
_FAIL_RETRY_S = 300.0         # if a fetch failed, don't re-try for 5 minutes


class HistoryCache:
    """Per-symbol daily cache. Thread-safe. One instance per server process is enough."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._symbols: dict[tuple[str, date], dict] = {}     # (symbol, trading_date) -> payload
        self._token_cache: dict[tuple[str, str], Optional[int]] = {}   # (exch, sym) -> token
        self._token_loaded_at: float = 0.0
        self._nifty_hist: dict[date, list] = {}              # trading_date -> daily bars

    # ── instrument token lookup ────────────────────────────────────
    def _tokens_fresh(self) -> bool:
        return (time.time() - self._token_loaded_at) < 6 * 3600.0

    def _refresh_tokens(self, broker, exchange: str) -> None:
        if broker is None:
            return
        try:
            insts = broker.get_instruments(exchange) or []
        except Exception as exc:
            logger.debug("get_instruments(%s) failed: %s", exchange, exc)
            return
        with self._lock:
            for i in insts:
                sym = (i.get("tradingsymbol") or "").strip()
                tok = i.get("instrument_token")
                if not sym or not tok:
                    continue
                self._token_cache[(exchange, sym)] = int(tok)
            self._token_loaded_at = time.time()

    def token(self, broker, exchange: str, symbol: str) -> Optional[int]:
        key = (exchange, symbol)
        if key in self._token_cache:
            return self._token_cache[key]
        if not self._tokens_fresh():
            self._refresh_tokens(broker, exchange)
        return self._token_cache.get(key)

    # ── per-symbol daily payload ───────────────────────────────────
    def get(self, broker, exchange: str, symbol: str, trading_date: date,
            inst_label: Optional[str] = None) -> dict:
        """Returns the cached daily payload, fetching if stale/missing.

        A fully-blank fetch (broker not yet connected, token not yet loaded, HTTP
        hiccup) is NOT cached — the next tick retries. Only partial or full
        successes are cached, so a transient failure doesn't poison a symbol for
        the rest of the day.
        """
        key = (symbol, trading_date)
        with self._lock:
            cached = self._symbols.get(key)
        if cached is not None:
            payload = dict(cached)
            payload["inst_label"] = inst_label
            return payload
        payload = self._fetch(broker, exchange, symbol, trading_date)
        payload["inst_label"] = inst_label
        has_anything = any(payload.get(k) is not None for k in
                           ("ema20", "ema50", "avg_volume_20d",
                            "beta", "today_delivery_pct"))
        if has_anything:
            with self._lock:
                self._symbols[key] = {k: v for k, v in payload.items()
                                       if k != "inst_label"}
        return payload

    # ── NIFTY daily history (for beta) ─────────────────────────────
    def _nifty_bars(self, broker, trading_date: date) -> list[dict]:
        if trading_date in self._nifty_hist:
            return self._nifty_hist[trading_date]
        if broker is None:
            return []
        try:
            from_date = trading_date - timedelta(days=100)
            bars = broker.get_historical_data(
                NIFTY_TOKEN, from_date, trading_date, "day", oi=False) or []
        except Exception as exc:
            logger.debug("NIFTY history fetch failed: %s", exc)
            bars = []
        with self._lock:
            self._nifty_hist[trading_date] = bars
        return bars

    def _fetch(self, broker, exchange: str, symbol: str, trading_date: date) -> dict:
        """Does the real work: resolves token, pulls 60-day history, computes derived fields."""
        out = {
            "ema20": None, "ema50": None,
            "avg_volume_20d": None, "beta": None,
            "today_delivery_pct": None, "median_delivery_pct_20d": None,
        }
        if broker is None:
            return out
        tok = self.token(broker, exchange, symbol)
        if not tok:
            return out
        try:
            from_date = trading_date - timedelta(days=100)
            bars = broker.get_historical_data(tok, from_date, trading_date, "day",
                                              oi=False) or []
        except Exception as exc:
            logger.debug("history fetch failed for %s: %s", symbol, exc)
            return out
        if not bars:
            return out

        # EMAs on closes
        closes = [float(b.get("close") or 0) for b in bars if b.get("close") is not None]
        if len(closes) >= 20:
            out["ema20"] = _ema(closes, 20)
        if len(closes) >= 50:
            out["ema50"] = _ema(closes, 50)

        # 20-day volume average (exclude today if present as last bar)
        vols = [float(b.get("volume") or 0) for b in bars[-21:-1]
                if b.get("volume") is not None]
        if len(vols) >= 10:
            out["avg_volume_20d"] = sum(vols) / len(vols)

        # Beta vs NIFTY over the last ~60 daily returns
        nifty_bars = self._nifty_bars(broker, trading_date)
        if nifty_bars and len(closes) >= 30:
            out["beta"] = _beta(bars[-60:], nifty_bars[-60:])

        # Delivery data from institutional_flow's existing cache
        deliv = _delivery_for(symbol, trading_date)
        if deliv:
            out["today_delivery_pct"] = deliv.get("today_pct")
            out["median_delivery_pct_20d"] = deliv.get("median_pct")

        return out

    def invalidate(self, symbol: Optional[str] = None) -> None:
        with self._lock:
            if symbol is None:
                self._symbols.clear()
            else:
                self._symbols = {k: v for k, v in self._symbols.items() if k[0] != symbol}


# ── math helpers ──────────────────────────────────────────────────────
def _ema(values: list[float], period: int) -> Optional[float]:
    if not values or len(values) < period:
        return None
    k = 2.0 / (period + 1)
    ema = sum(values[:period]) / period
    for v in values[period:]:
        ema = v * k + ema * (1 - k)
    return round(ema, 2)


def _beta(stock_bars: list[dict], nifty_bars: list[dict]) -> Optional[float]:
    """Slope of stock daily return regressed on NIFTY daily return. ≈ 1 for the average stock."""
    sdates = {b.get("date"): float(b.get("close") or 0) for b in stock_bars if b.get("close")}
    ndates = {b.get("date"): float(b.get("close") or 0) for b in nifty_bars if b.get("close")}
    common = sorted(set(sdates) & set(ndates))
    if len(common) < 20:
        return None
    s_rets, n_rets = [], []
    for i in range(1, len(common)):
        s_prev, s_cur = sdates[common[i - 1]], sdates[common[i]]
        n_prev, n_cur = ndates[common[i - 1]], ndates[common[i]]
        if s_prev and n_prev:
            s_rets.append((s_cur - s_prev) / s_prev)
            n_rets.append((n_cur - n_prev) / n_prev)
    if len(s_rets) < 15:
        return None
    n_mean = sum(n_rets) / len(n_rets)
    s_mean = sum(s_rets) / len(s_rets)
    num = sum((n - n_mean) * (s - s_mean) for n, s in zip(n_rets, s_rets))
    den = sum((n - n_mean) ** 2 for n in n_rets)
    if den <= 0:
        return None
    return round(num / den, 3)


def _delivery_for(symbol: str, trading_date: date) -> Optional[dict]:
    """Pull today's delivery % and 20-day median for ``symbol`` from institutional_flow.

    Uses the module's already-cached delivery window (fetched daily when the
    institutional_flow page is viewed or when backfill runs). If that data is not
    present, returns None — the component drops out and the score reweights.
    """
    try:
        from research.institutional_flow import sources as SRC
        from research.institutional_flow import session as SESS
    except Exception as exc:
        logger.debug("institutional_flow import failed: %s", exc)
        return None
    try:
        win = SRC.fetch_delivery_window(trading_date, sessions=21,
                                        is_trading_day=SESS.is_trading_day)
    except Exception as exc:
        logger.debug("fetch_delivery_window failed: %s", exc)
        return None
    if not win or not win.get("available"):
        return None
    sessions = win.get("sessions") or []
    by_session = win.get("by_session") or {}
    if not sessions:
        return None
    sym_key = symbol.upper()
    today_row = (by_session.get(sessions[0]) or {}).get(sym_key)
    today_pct = None
    if today_row:
        today_pct = _num_safe(today_row.get("delivery_pct"))
    prior = sessions[1:]
    deliveries = []
    for sess in prior:
        row = (by_session.get(sess) or {}).get(sym_key)
        if row:
            v = _num_safe(row.get("delivery_pct"))
            if v is not None:
                deliveries.append(v)
    median = None
    if deliveries:
        s = sorted(deliveries)
        n = len(s)
        median = s[n // 2] if n % 2 == 1 else (s[n // 2 - 1] + s[n // 2]) / 2.0
    return {"today_pct": today_pct, "median_pct": median}


def _num_safe(v) -> Optional[float]:
    try:
        return float(v) if v is not None else None
    except (TypeError, ValueError):
        return None


# module-level singleton — one cache per process
CACHE = HistoryCache()
