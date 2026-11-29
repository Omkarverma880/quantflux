"""
Which option contract a signal means, resolved from the broker's own instrument master.

Nothing here is computed from a calendar or a constant:

    expiry      read from the listed contracts, so a holiday-shifted expiry is the real one
    lot size    read from the contract record — exchanges revise it, and a stale constant
                would size every order wrongly
    strike      the listed strike nearest ATM (plus any configured offset), so a strike grid
                change never produces a contract that does not exist

The index registry is imported for its exchange and spot keys only. Nothing in the OI Lab is
called or changed.
"""
from __future__ import annotations

import threading
from datetime import date, datetime
from typing import Optional

from core.logger import get_logger
from research.oi_lab import indices as IX

logger = get_logger("research.oi_autotrade.contracts")

_cache: dict[tuple[str, date], list[dict]] = {}
_lock = threading.Lock()


def _as_date(v) -> Optional[date]:
    if isinstance(v, datetime):
        return v.date()
    if isinstance(v, date):
        return v
    if isinstance(v, str) and v:
        try:
            return datetime.fromisoformat(v[:10]).date()
        except ValueError:
            return None
    return None


def chain(broker, index: str, today: Optional[date] = None) -> list[dict]:
    """Every live option contract for the index, cached for the day."""
    today = today or IX.now_ist().date()
    cfg = IX.get(index)
    key = (cfg["key"], today)
    with _lock:
        if key in _cache:
            return _cache[key]
    rows = []
    for i in broker.get_instruments(cfg["exch"]) or []:
        if i.get("name") != cfg["key"] or i.get("instrument_type") not in ("CE", "PE"):
            continue
        exp = _as_date(i.get("expiry"))
        if not exp or exp < today:
            continue
        rows.append({"tradingsymbol": i["tradingsymbol"],
                     "instrument_token": int(i["instrument_token"]),
                     "option_type": i["instrument_type"],
                     "strike": float(i.get("strike") or 0),
                     "expiry": exp,
                     "lot_size": int(i.get("lot_size") or 0),
                     "exchange": cfg["exch"]})
    with _lock:
        # drop stale days so the cache never grows
        for k in [k for k in _cache if k[1] != today]:
            _cache.pop(k, None)
        _cache[key] = rows
    return rows


def expiry_for(expiries: list[date], kind: str, today: date) -> Optional[date]:
    """Weekly = the nearest listed expiry. Monthly = the last listed expiry of this month,
    rolling to next month's once this month's has passed."""
    ex = sorted({e for e in expiries if e >= today})
    if not ex:
        return None
    if kind != "monthly":
        return ex[0]
    by_month: dict[tuple[int, int], date] = {}
    for e in ex:
        k = (e.year, e.month)
        if k not in by_month or e > by_month[k]:
            by_month[k] = e
    return sorted(by_month.values())[0]


def spot(broker, index: str) -> Optional[float]:
    key = IX.get(index)["spot"]
    try:
        q = (broker.get_quote([key]) or {}).get(key) or {}
        px = float(q.get("last_price") or 0)
        return px if px > 0 else None
    except Exception as exc:
        logger.debug("spot quote failed for %s: %s", index, exc)
        return None


def resolve(broker, index: str, side: str, spot_px: float, expiry_kind: str = "weekly",
            itm_points: int = 0, today: Optional[date] = None) -> dict:
    """The contract for one signal, or a reason it cannot be found."""
    today = today or IX.now_ist().date()
    rows = [r for r in chain(broker, index, today) if r["option_type"] == side]
    if not rows:
        return {"ok": False, "why": f"no {index} {side} contracts are listed"}
    exp = expiry_for([r["expiry"] for r in rows], expiry_kind, today)
    if exp is None:
        return {"ok": False, "why": f"no {expiry_kind} expiry is listed for {index}"}
    listed = sorted({r["strike"] for r in rows if r["expiry"] == exp})
    if not listed:
        return {"ok": False, "why": f"no strikes listed for {index} {exp}"}
    atm = min(listed, key=lambda s: abs(s - spot_px))
    # In the money is BELOW the ATM strike for a call and ABOVE it for a put. Points are
    # measured from the ATM strike, then matched to the nearest listed strike, so a grid
    # change can never produce a contract that does not exist.
    want = atm - itm_points if side == "CE" else atm + itm_points
    strike = min(listed, key=lambda s: abs(s - want))
    rec = next((r for r in rows if r["expiry"] == exp and r["strike"] == strike), None)
    if rec is None:
        return {"ok": False, "why": f"{index} {strike:g} {side} {exp} is not listed"}
    if rec["lot_size"] <= 0:
        return {"ok": False, "why": f"{rec['tradingsymbol']} has no lot size in the "
                                     f"instrument master — refusing to guess one"}
    return {"ok": True, **rec, "atm": atm, "itm_points": int(itm_points),
            "moneyness": "ATM" if strike == atm else f"ITM {abs(strike - atm):g}",
            "dte": (exp - today).days}
