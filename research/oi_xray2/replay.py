"""
Replay — minute-by-minute playback of a recorded trading day.

Combines two already-present sources:
  · OIBiasTick — the OI Lab's own recorded score + spot (one row per minute per index)
  · market_store "spot" — per-minute index OHLCV when available (enriches the bars with
    real intra-minute high/low)

Returns a time series the UI can scrub or play through. Nothing is written here; the
bias tape and market_store are both read-only from this module.
"""
from __future__ import annotations

from datetime import date
from typing import Optional

import pandas as pd

from core.models import OIBiasTick
from research.market_store import store as MS


def session(db, index: str, trading_date: date) -> dict:
    """One session's replay data for the index."""
    index = index.upper()
    rows = (db.query(OIBiasTick)
              .filter(OIBiasTick.index_key == index,
                      OIBiasTick.trading_date == trading_date)
              .order_by(OIBiasTick.minute.asc()).all())
    if not rows:
        return {"index": index, "available": False,
                "message": f"No recorded bias tape for {index} on {trading_date}.",
                "trading_date": trading_date.isoformat(), "frames": []}
    # merge spot OHLC where the market_store has it
    ohlc: dict[int, dict] = {}
    try:
        d = MS.read("spot", index, trading_date.isoformat(), trading_date.isoformat(),
                    ["timestamp", "open", "high", "low", "close", "volume"])
    except Exception:
        d = None
    if d is not None and not d.empty:
        d["ts"] = pd.to_datetime(d["timestamp"])
        d["m"] = d["ts"].dt.hour * 60 + d["ts"].dt.minute
        d = d.sort_values("m").drop_duplicates("m", keep="last")
        for _, r in d.iterrows():
            ohlc[int(r["m"])] = {
                "o": float(r["open"]), "h": float(r["high"]),
                "l": float(r["low"]), "c": float(r["close"]),
                "v": float(r.get("volume") or 0),
            }

    frames = []
    high_so_far = float("-inf"); low_so_far = float("inf"); open_spot = None
    for r in rows:
        m = int(r.minute)
        bar = ohlc.get(m, {})
        spot = float(r.spot) if r.spot is not None else bar.get("c")
        if open_spot is None and spot is not None:
            open_spot = spot
        if spot is not None:
            high_so_far = max(high_so_far, spot); low_so_far = min(low_so_far, spot)
        frames.append({
            "minute": m, "time": f"{m // 60:02d}:{m % 60:02d}",
            "score": float(r.score) if r.score is not None else None,
            "label": r.label, "spot": spot,
            "spot_open": bar.get("o"), "spot_high": bar.get("h"),
            "spot_low": bar.get("l"), "spot_close": bar.get("c"),
            "pcr_oi": float(r.pcr_oi) if r.pcr_oi is not None else None,
            "max_pain": float(r.max_pain) if r.max_pain is not None else None,
            "straddle": float(r.straddle) if r.straddle is not None else None,
            "atm_iv": float(r.atm_iv) if r.atm_iv is not None else None,
            "running_high": high_so_far if high_so_far != float("-inf") else None,
            "running_low": low_so_far if low_so_far != float("inf") else None,
        })

    return {
        "index": index, "available": True,
        "trading_date": trading_date.isoformat(),
        "frames": frames, "count": len(frames),
        "open": open_spot, "high": high_so_far if high_so_far != float("-inf") else None,
        "low": low_so_far if low_so_far != float("inf") else None,
        "note": ("Replay rebuilt from the OI Lab bias tape (score + spot per minute). "
                 "The full option chain per minute is NOT stored, so only the score, the "
                 "running OI Lab summary (PCR, max pain, straddle, ATM IV) and the "
                 "index OHLC (when market_store has it) are available per frame."),
    }


def sessions(db, index: str, limit: int = 30) -> dict:
    """Which dates have a recorded tape for this index — for the date picker."""
    from sqlalchemy import func
    rows = (db.query(OIBiasTick.trading_date, func.count(OIBiasTick.id))
              .filter(OIBiasTick.index_key == index.upper())
              .group_by(OIBiasTick.trading_date)
              .order_by(OIBiasTick.trading_date.desc())
              .limit(max(1, min(int(limit), 365))).all())
    return {"index": index.upper(),
            "sessions": [{"date": d.isoformat(), "minutes": int(n)} for d, n in rows],
            "count": len(rows)}
