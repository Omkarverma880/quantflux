"""
OI X-Ray 2.0 API — pattern scanner, approximated footprint, replay.

    GET  /patterns?index=&days=&interval=   candlestick + chart pattern scan
    GET  /footprint?index=&date=&interval=  OHLCV-approximated per-minute delta + CVD
    GET  /replay?index=&date=               minute-by-minute score+spot playback
    GET  /replay/sessions?index=            which dates have a recorded tape

Isolated from every existing route and engine. Reads from market_store and OIBiasTick
only; writes nothing anywhere.
"""
from __future__ import annotations

import math
import traceback
from datetime import date
from functools import wraps

import numpy as np
from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from core.auth import login_required
from core.database import get_db
from core.logger import get_logger
from research.oi_xray2 import footprint as FP
from research.oi_xray2 import patterns as PT
from research.oi_xray2 import replay as RP

router = APIRouter()
logger = get_logger("api.oi_xray2")


def json_safe(o):
    if isinstance(o, (np.floating, float)):
        o = float(o)
        return o if math.isfinite(o) else None
    if isinstance(o, np.integer):
        return int(o)
    if isinstance(o, np.bool_):
        return bool(o)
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


@router.get("/patterns")
@safe("patterns")
def patterns(index: str = "NIFTY", days: int = 20, interval: int = 15,
             user_id: int = Depends(login_required)):
    days = max(2, min(int(days), 120))
    interval = max(1, min(int(interval), 240))
    return {"status": "ok", **PT.scan(index, days=days, interval_min=interval)}


@router.get("/footprint")
@safe("footprint")
def footprint(index: str = "NIFTY", date: str | None = None, interval: int = 1,
              user_id: int = Depends(login_required)):
    from datetime import date as _d
    day = _d.fromisoformat(date) if date else _d.today()
    interval = max(1, min(int(interval), 60))
    return {"status": "ok", **FP.day(index, day, interval_min=interval)}


@router.get("/replay")
@safe("replay")
def replay(index: str = "NIFTY", date: str | None = None,
           user_id: int = Depends(login_required), db: Session = Depends(get_db)):
    from datetime import date as _d
    day = _d.fromisoformat(date) if date else _d.today()
    return {"status": "ok", **RP.session(db, index, day)}


@router.get("/replay/sessions")
@safe("replay_sessions")
def replay_sessions(index: str = "NIFTY", limit: int = 30,
                    user_id: int = Depends(login_required), db: Session = Depends(get_db)):
    return {"status": "ok", **RP.sessions(db, index, limit=limit)}
