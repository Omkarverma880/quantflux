"""
Option premium sourcing for the Scalper.

The Scalper's research is about the OI Lab score. What the user *actually trades*
is a bought ATM / ITM option, so the ledger must show the option's premium at
entry, at exit, and the resulting ₹ P&L — not only the index-point audit that
the engine computes internally.

This module is the single place those premiums come from:

  * ``live_quote(broker, symbol, exchange)`` — reads the broker's last_price
    (live / paper-today / live-today). One quote call, no state.
  * ``store_price(underlying, strike, opt_type, day, minute, expiry)`` — reads
    the one-minute option close from ``research.market_store`` (backtest and
    past-day paper).
  * ``resolve_premium(...)`` — tries live first, then store; returns the price
    and where it came from so the ledger can show provenance.

Designed to NEVER raise. A missing quote is returned as ``(None, "unavailable")``
and the caller writes that to the ledger — the audit is honest.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta
from typing import Optional

from core.logger import get_logger

logger = get_logger("research.scalper.premium")


def live_quote(broker, symbol: str, exchange: str = "NFO") -> Optional[float]:
    """Broker last_price for one tradingsymbol. None if the quote cannot be read."""
    if broker is None or not symbol:
        return None
    key = f"{exchange}:{symbol}"
    try:
        q = (broker.get_quote([key]) or {}).get(key) or {}
        px = float(q.get("last_price") or 0.0)
        return px if px > 0 else None
    except Exception as exc:
        logger.debug("live_quote failed for %s: %s", key, exc)
        return None


def store_price(underlying: str, strike: float, opt_type: str, day: date,
                minute: int, expiry: Optional[date] = None) -> Optional[float]:
    """Read an option's one-minute CLOSE from the parquet market store.

    Matches by (strike, option_type, expiry when supplied). The minute key is the
    HH:MM portion of the timestamp, matching how the Scalper engine indexes bars.
    Returns the close in rupees, or None if the row is not there.
    """
    try:
        from research.market_store import store as MS
        d = MS.read("options", underlying, day.isoformat(), day.isoformat(),
                    columns=["timestamp", "strike", "option_type", "expiry_date",
                             "close"])
    except Exception as exc:
        logger.debug("market_store read failed %s %s: %s", underlying, day, exc)
        return None
    if d is None or d.empty:
        return None
    try:
        import pandas as pd
        d = d.copy()
        d["option_type"] = d["option_type"].astype(str).str.upper()
        f = (d["option_type"] == str(opt_type).upper()) & \
            (d["strike"].astype(float).round(2) == round(float(strike), 2))
        if expiry is not None:
            d["expiry_date"] = pd.to_datetime(d["expiry_date"]).dt.date
            f = f & (d["expiry_date"] == expiry)
        d = d[f]
        if d.empty:
            return None
        d["ts"] = pd.to_datetime(d["timestamp"])
        d["m"] = d["ts"].dt.hour * 60 + d["ts"].dt.minute
        # pick the row for this minute; else the latest row at or before it.
        exact = d[d["m"] == int(minute)]
        if not exact.empty:
            return float(exact.iloc[-1]["close"])
        before = d[d["m"] <= int(minute)].sort_values("m")
        if not before.empty:
            return float(before.iloc[-1]["close"])
    except Exception as exc:
        logger.debug("market_store match failed: %s", exc)
    return None


def resolve_premium(broker, underlying: str, symbol: Optional[str],
                    exchange: Optional[str], strike: Optional[float],
                    opt_type: str, day: date, minute: int,
                    expiry: Optional[date] = None,
                    prefer: str = "live") -> tuple[Optional[float], str]:
    """Resolve an option's price with provenance.

    prefer='live' (paper-today / live): broker quote first, parquet fallback.
    prefer='store' (backtest / past-day paper): parquet first, no live fallback.
    Returns ``(price, source)`` where source is one of
        ``broker_quote`` | ``store`` | ``unavailable``.
    """
    if prefer == "live":
        px = live_quote(broker, symbol or "", exchange or "NFO")
        if px is not None:
            return px, "broker_quote"
        if strike is not None:
            px = store_price(underlying, strike, opt_type, day, minute, expiry)
            if px is not None:
                return px, "store"
        return None, "unavailable"
    # backtest / historical
    if strike is not None:
        px = store_price(underlying, strike, opt_type, day, minute, expiry)
        if px is not None:
            return px, "store"
    return None, "unavailable"


def broker_fill_price(broker, order_id: str) -> Optional[float]:
    """Average fill price of a broker order id, or None if it cannot be read.

    Used by live Scalper trades so the ledger shows the actual fill, not the
    quote at the time the order was placed.
    """
    if broker is None or not order_id:
        return None
    try:
        orders = broker.get_orders() or []
    except Exception as exc:
        logger.debug("broker.get_orders failed: %s", exc)
        return None
    for o in orders:
        if str(o.get("order_id")) != str(order_id):
            continue
        try:
            avg = float(o.get("average_price") or 0.0)
            if avg > 0:
                return avg
        except Exception:
            return None
    return None
