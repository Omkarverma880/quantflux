"""
Intraday levels — VWAP (with ±1σ / ±2σ bands), ORB (first 15 min), and the
previous day's PDH / PDL / PDC / PDV. Every Indian scalper references these.

All math runs on market_store 1-minute bars; a missing day returns {"ok": False, "why"}
rather than a crash. No new data source, no new dependency.
"""
from __future__ import annotations

import math
from datetime import date, timedelta
from typing import Optional

try:
    import numpy as np
    import pandas as pd
except Exception:   # pragma: no cover
    np = None; pd = None


def _bars(index: str, day: date, broker=None):
    """1-min OHLCV for ``index`` on ``day``.

    Primary source: market_store. If market_store hasn't got today's bars
    yet (common when the ingestor runs behind the live session) and a
    broker is supplied, fall back to Zerodha's historical API so the
    live cards don't sit empty during trading hours.
    """
    if pd is None:
        return None
    d = None
    try:
        from research.market_store import store as MS
        d = MS.read("spot", index, day.isoformat(), day.isoformat(),
                    columns=["timestamp", "open", "high", "low", "close", "volume"])
    except Exception:
        d = None
    if d is None or d.empty:
        # Broker fallback — only for today, only when a broker is available.
        if broker is not None:
            from datetime import date as _date
            if day == _date.today():
                d = _broker_minute_bars_today(broker, index, day)
    if d is None or len(d) == 0:
        return None
    d = d.copy()
    d["ts"] = pd.to_datetime(d["timestamp"])
    d = d.sort_values("ts").reset_index(drop=True)
    d["minute"] = d["ts"].dt.hour * 60 + d["ts"].dt.minute
    d["tp"] = (d["high"].astype(float) + d["low"].astype(float)
               + d["close"].astype(float)) / 3.0
    d["vol"] = d["volume"].fillna(0).astype(float) if "volume" in d.columns else 0.0
    return d


def _broker_minute_bars_today(broker, index: str, day: date):
    """Fetch today's 1-min index spot bars from Zerodha. Returns a
    DataFrame matching market_store's schema (``timestamp, open, high,
    low, close, volume``) or None on any failure."""
    if pd is None:
        return None
    try:
        from research.oi_lab import indices as _IX
        from datetime import datetime as _dt
        cfg = _IX.get(index)
        spot_key = cfg["spot"]
        q = (broker.get_quote([spot_key]) or {}).get(spot_key) or {}
        tok = int(q.get("instrument_token") or 0)
        if tok <= 0:
            return None
        kite = getattr(broker, "kite", None)
        if kite is None:
            return None
        start_dt = _dt(day.year, day.month, day.day, 9, 15)
        end_dt   = _dt(day.year, day.month, day.day, 15, 30)
        bars = kite.historical_data(tok, start_dt, end_dt, "minute", continuous=False)
    except Exception:
        return None
    if not bars:
        return None
    rows = []
    for b in bars:
        ts = b.get("date") or b.get("timestamp")
        if ts is None:
            continue
        rows.append({"timestamp": ts,
                     "open": float(b.get("open") or 0),
                     "high": float(b.get("high") or 0),
                     "low":  float(b.get("low")  or 0),
                     "close": float(b.get("close") or 0),
                     "volume": float(b.get("volume") or 0)})
    if not rows:
        return None
    return pd.DataFrame(rows)


def _vwap(d) -> dict:
    """Session VWAP + ±1σ / ±2σ bands, both computed volume-weighted when
    volume is present; range-proxy weights (high-low) otherwise so the index
    spot (which carries no volume from Kite) still produces meaningful bands.
    """
    if d is None or d.empty:
        return {"ok": False, "why": "no intraday bars"}
    w = d["vol"].copy()
    proxy = w.sum() <= 0
    if proxy:
        w = (d["high"].astype(float) - d["low"].astype(float)).clip(lower=0.01)
    tpw = (d["tp"] * w).cumsum()
    wsum = w.cumsum()
    vwap = tpw / wsum.replace(0, 1e-9)
    # rolling variance around VWAP
    var = (((d["tp"] - vwap) ** 2) * w).cumsum() / wsum.replace(0, 1e-9)
    sd = var.pow(0.5)
    last = {
        "vwap":  float(vwap.iloc[-1]),
        "upper": float(vwap.iloc[-1] + sd.iloc[-1]),
        "lower": float(vwap.iloc[-1] - sd.iloc[-1]),
        "upper2": float(vwap.iloc[-1] + 2 * sd.iloc[-1]),
        "lower2": float(vwap.iloc[-1] - 2 * sd.iloc[-1]),
        "proxy": bool(proxy),
    }
    return {"ok": True, **last}


def _orb(d, minutes: int = 15) -> dict:
    """First ``minutes`` of the session define the ORB high / low. Then we
    check if the current bar has closed above/below that range."""
    if d is None or d.empty:
        return {"ok": False, "why": "no intraday bars"}
    session_open = 9 * 60 + 15
    win = d[d["minute"] < session_open + minutes]
    if win.empty:
        return {"ok": False, "why": f"session has < {minutes} min of bars"}
    high = float(win["high"].astype(float).max())
    low = float(win["low"].astype(float).min())
    after = d[d["minute"] >= session_open + minutes]
    broken = None
    if not after.empty:
        if after["high"].astype(float).max() > high and after["low"].astype(float).min() >= low:
            broken = "up"
        elif after["low"].astype(float).min() < low and after["high"].astype(float).max() <= high:
            broken = "down"
        elif after["high"].astype(float).max() > high and after["low"].astype(float).min() < low:
            broken = "both"
    return {"ok": True, "high": high, "low": low, "range": high - low,
            "broken": broken, "minutes": minutes}


def _prev_session(index: str, today: date) -> Optional[date]:
    """The most recent trading day with bars before ``today``."""
    from research.market_store import store as MS
    look_back = 10
    for i in range(1, look_back + 1):
        cand = today - timedelta(days=i)
        try:
            d = MS.read("spot", index, cand.isoformat(), cand.isoformat(),
                        columns=["timestamp"])
            if d is not None and not d.empty:
                return cand
        except Exception:
            continue
    return None


def _prev_day(index: str, today: date) -> dict:
    prev = _prev_session(index, today)
    if prev is None:
        return {"ok": False, "why": "no prior session found"}
    d = _bars(index, prev)
    if d is None or d.empty:
        return {"ok": False, "why": f"no bars for {prev}"}
    high = float(d["high"].astype(float).max())
    low = float(d["low"].astype(float).min())
    close = float(d["close"].astype(float).iloc[-1])
    pdv = _vwap(d).get("vwap")
    return {"ok": True, "date": prev.isoformat(),
            "pdh": high, "pdl": low, "pdc": close, "pdv": pdv}


def build(index: str, today: date, broker=None) -> dict:
    """One call for every intraday level the UI shows.

    ``broker`` is optional; when supplied, missing market_store bars for
    today fall back to a direct Zerodha historical-API read so the live
    cards stay populated during the session."""
    d = _bars(index, today, broker=broker)
    return {
        "ok": d is not None and not d.empty,
        "today": today.isoformat(),
        "vwap": _vwap(d),
        "orb":  _orb(d, 15),
        "prev_day": _prev_day(index, today),
    }
