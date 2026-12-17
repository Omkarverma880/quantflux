"""
API routes for the OI Lab's Bias Tape (OI Lab → Bias Tape).

    /sessions   which dates have a recording, for the date picker
    /series     one session at 1 / 5 / 15 / 30 / 60 minutes, with the index beside the score
    /record     capture the current minute now, for when you want a reading without waiting
    /purge      delete recordings, only when explicitly asked

Read-only with respect to the OI Lab itself: the score is taken from its existing snapshot
and stored. No OI Lab behaviour is changed by anything here, and there is no order path.
"""
from __future__ import annotations

import math
import traceback
from datetime import date
from functools import wraps

import numpy as np
from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy.orm import Session

from core.auth import login_required
from core.broker import get_user_broker
from core.database import get_db
from core.logger import get_logger
from research.oi_lab import bias_tape as TAPE
from research.oi_lab import indices as IX

router = APIRouter()
logger = get_logger("api.oi_bias")


def json_safe(o):
    if isinstance(o, (np.floating, float)):
        o = float(o)
        return o if math.isfinite(o) else None
    if isinstance(o, np.integer):
        return int(o)
    if isinstance(o, np.bool_):
        return bool(o)
    if isinstance(o, np.ndarray):
        return [json_safe(v) for v in o.tolist()]
    if isinstance(o, dict):
        return {str(k): json_safe(v) for k, v in o.items()}
    if isinstance(o, (list, tuple, set)):
        return [json_safe(v) for v in o]
    if hasattr(o, "isoformat"):
        return o.isoformat()
    return o


def safe(name: str):
    def deco(fn):
        @wraps(fn)
        def wrapper(*a, **k):
            try:
                out = fn(*a, **k)
                return json_safe(out) if isinstance(out, (dict, list)) else out
            except ValueError as exc:
                return {"status": "error", "message": str(exc)[:300]}
            except Exception as exc:
                logger.error("%s failed: %s | %s", name, exc, traceback.format_exc())
                return {"status": "error",
                        "message": f"{name}: {type(exc).__name__} — {exc}"[:300]}
        return wrapper
    return deco


def _broker(db: Session, user_id: int):
    from core.auth import UserZerodhaAuth
    try:
        if not UserZerodhaAuth.is_authenticated(db, user_id):
            return None
    except Exception:
        return None
    return get_user_broker(db, user_id)


def _index(v: str | None) -> str:
    k = (v or "NIFTY").upper()
    if k not in IX.INDICES:
        raise ValueError(f"index must be one of {', '.join(IX.INDICES)}")
    return k


class PurgeReq(BaseModel):
    index: str | None = None
    before: str | None = None


class BulkExportReq(BaseModel):
    """Raw-rows export so backtests / downstream tools can replay the exact
    tape the live engine used. No aggregation is done here — every stored
    minute of every requested index between the dates is returned as-is."""
    indices: list[str] | None = None        # default: all recorded indices
    start: str | None = None                # ISO date; inclusive; None = earliest
    end: str | None = None                  # ISO date; inclusive; None = today
    dates: list[str] | None = None          # optional explicit date list — wins over start/end


@router.get("/meta")
@safe("meta")
def meta(user_id: int = Depends(login_required), db: Session = Depends(get_db)):
    return {
        "status": "ok",
        "connected": _broker(db, user_id) is not None,
        "timeframes": list(TAPE.TIMEFRAMES),
        "recorded_indices": list(TAPE.DEFAULT_INDICES),
        "indices": [{"key": k, "label": IX.INDICES[k]["label"]} for k in IX.INDICES],
        "note": ("The tape records while the market is open and Zerodha is connected. It "
                 "cannot be backfilled: the score is computed from the live option chain, "
                 "and that chain is gone once the minute has passed."),
    }


@router.get("/sessions")
@safe("sessions")
def sessions(index: str = "NIFTY", limit: int = 60,
             user_id: int = Depends(login_required), db: Session = Depends(get_db)):
    return {"status": "ok", **TAPE.sessions(db, _index(index), limit)}


@router.get("/series")
@safe("series")
def series(index: str = "NIFTY", day: str | None = None, timeframe: int = 1,
           user_id: int = Depends(login_required), db: Session = Depends(get_db)):
    if day:
        date.fromisoformat(day)
    return {"status": "ok", **TAPE.series(db, _index(index), day, timeframe)}


@router.post("/record")
@safe("record")
def record(index: str = "NIFTY", user_id: int = Depends(login_required),
           db: Session = Depends(get_db)):
    """Capture this minute now, rather than waiting for the background loop."""
    broker = _broker(db, user_id)
    if broker is None:
        return {"status": "ok",
                "result": {"written": [], "skipped": ["no broker"], "errors": [],
                           "message": "Connect Zerodha — the score is read from the live chain."}}
    from research.oi_lab.live import SERVICE
    return {"status": "ok",
            "result": TAPE.record(db, broker, SERVICE, indices=[_index(index)])}


@router.post("/purge")
@safe("purge")
def purge(req: PurgeReq, user_id: int = Depends(login_required),
          db: Session = Depends(get_db)):
    idx = _index(req.index) if req.index else None
    if req.before:
        date.fromisoformat(req.before)
    return {"status": "ok", **TAPE.purge(db, idx, req.before)}


@router.post("/export")
@safe("export")
def export(req: BulkExportReq, user_id: int = Depends(login_required),
           db: Session = Depends(get_db)):
    """Raw-rows export of OIBiasTick.

    Response: ``{"status":"ok", "rows":[{index, trading_date, minute, time,
    score, label, spot, pcr_oi, max_pain, straddle, atm_iv}, …],
    "count":N, "indices":[...], "date_range":{start,end}}``

    Used by the Gap+Score+ORB backtest to replay the exact scores the live
    engine recorded, and by the user to download the tape for external
    analysis. Nothing in the OI Lab itself is changed by this route.
    """
    from core.models import OIBiasTick
    from datetime import datetime as _dt

    indices: list[str] = []
    if req.indices:
        for v in req.indices:
            k = (v or "").upper()
            if k in IX.INDICES:
                indices.append(k)
    if not indices:
        indices = list(TAPE.DEFAULT_INDICES)

    q = db.query(OIBiasTick).filter(OIBiasTick.index_key.in_(indices))

    if req.dates:
        explicit = []
        for d in req.dates:
            try:
                explicit.append(_dt.fromisoformat(d).date())
            except Exception:
                continue
        if explicit:
            q = q.filter(OIBiasTick.trading_date.in_(explicit))
    else:
        if req.start:
            q = q.filter(OIBiasTick.trading_date >= _dt.fromisoformat(req.start).date())
        if req.end:
            q = q.filter(OIBiasTick.trading_date <= _dt.fromisoformat(req.end).date())

    rows_out = []
    seen_dates = set()
    for r in q.order_by(OIBiasTick.trading_date.asc(),
                        OIBiasTick.index_key.asc(),
                        OIBiasTick.minute.asc()).all():
        seen_dates.add(r.trading_date)
        rows_out.append({
            "index": r.index_key,
            "trading_date": r.trading_date.isoformat(),
            "minute": int(r.minute),
            "time": f"{int(r.minute)//60:02d}:{int(r.minute)%60:02d}",
            "score": float(r.score) if r.score is not None else None,
            "label": getattr(r, "label", None),
            "spot": float(r.spot) if r.spot is not None else None,
            "pcr_oi": float(r.pcr_oi) if getattr(r, "pcr_oi", None) is not None else None,
            "max_pain": float(r.max_pain) if getattr(r, "max_pain", None) is not None else None,
            "straddle": float(r.straddle) if getattr(r, "straddle", None) is not None else None,
            "atm_iv": float(r.atm_iv) if getattr(r, "atm_iv", None) is not None else None,
        })
    return {"status": "ok", "count": len(rows_out),
            "indices": indices, "rows": rows_out,
            "date_range": {
                "start": min(seen_dates).isoformat() if seen_dates else None,
                "end":   max(seen_dates).isoformat() if seen_dates else None,
                "days":  len(seen_dates)}}
