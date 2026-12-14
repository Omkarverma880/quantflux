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
              user_id: int = Depends(login_required),
              db: Session = Depends(get_db)):
    from datetime import date as _d
    day = _d.fromisoformat(date) if date else _d.today()
    interval = max(1, min(int(interval), 60))
    # Try to attach a broker so the live fallback can fetch today's candles when
    # the batch store is empty. Fails quietly if not authed — store path still runs.
    broker = None
    try:
        from core.auth import UserZerodhaAuth
        from core.broker import get_user_broker
        if UserZerodhaAuth.is_authenticated(db, user_id):
            broker = get_user_broker(db, user_id)
    except Exception:
        broker = None
    return {"status": "ok", **FP.day(index, day, interval_min=interval, broker=broker)}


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


# ── Bias momentum: rate-of-change of the bias score over 5/15/30-min windows.
# Pure read from OIBiasTick. No new table, no cache, no background write.
@router.get("/bias-momentum")
@safe("bias_momentum")
def bias_momentum(index: str = "NIFTY",
                  user_id: int = Depends(login_required),
                  db: Session = Depends(get_db)):
    from datetime import date
    from core.models import OIBiasTick
    day = date.today()
    rows = (db.query(OIBiasTick)
              .filter(OIBiasTick.index_key == index.upper(),
                      OIBiasTick.trading_date == day,
                      OIBiasTick.score.isnot(None))
              .order_by(OIBiasTick.minute.asc()).all())
    if not rows:
        return {"status": "ok", "available": False,
                "message": "no bias tape recorded yet today"}
    minutes = [int(r.minute) for r in rows]
    scores = [float(r.score) for r in rows]
    now_m = minutes[-1]
    cur = scores[-1]

    def _at(m_target):
        # last score at or before m_target
        best = None
        for i, m in enumerate(minutes):
            if m <= m_target:
                best = i
        return scores[best] if best is not None else None

    s5, s15, s30 = _at(now_m - 5), _at(now_m - 15), _at(now_m - 30)
    v5 = (cur - s5) if s5 is not None else None
    v15 = (cur - s15) if s15 is not None else None
    # classify
    state = "FLAT"
    if v5 is not None:
        if v5 >= 3 and cur > 0:
            state = "ACCELERATING BULLISH"
        elif v5 >= 3 and cur <= 0:
            state = "RECOVERING"
        elif v5 <= -3 and cur < 0:
            state = "ACCELERATING BEARISH"
        elif v5 <= -3 and cur >= 0:
            state = "REVERSING DOWN"
        elif abs(v5) < 1.5:
            state = "PLATEAUING"
        else:
            state = "DRIFTING"
    spark = [{"m": int(m), "s": round(float(s), 1)}
             for m, s in list(zip(minutes, scores))[-30:]]
    return {"status": "ok", "available": True,
            "current": round(cur, 1),
            "score_5m_ago": round(s5, 1) if s5 is not None else None,
            "score_15m_ago": round(s15, 1) if s15 is not None else None,
            "score_30m_ago": round(s30, 1) if s30 is not None else None,
            "velocity_5m": round(v5, 1) if v5 is not None else None,
            "velocity_15m": round(v15, 1) if v15 is not None else None,
            "state": state, "sparkline": spark, "bars": len(rows)}


# ── IV percentile over the recorded bias-tape window. Reads only atm_iv.
@router.get("/iv-percentile")
@safe("iv_percentile")
def iv_percentile(index: str = "NIFTY", days: int = 30,
                  user_id: int = Depends(login_required),
                  db: Session = Depends(get_db)):
    from datetime import date, timedelta
    from core.models import OIBiasTick
    days = max(5, min(int(days), 365))
    end = date.today()
    start = end - timedelta(days=days)
    rows = (db.query(OIBiasTick.atm_iv)
              .filter(OIBiasTick.index_key == index.upper(),
                      OIBiasTick.trading_date >= start,
                      OIBiasTick.atm_iv.isnot(None))
              .all())
    ivs = [float(r[0]) for r in rows if r[0] is not None]
    if len(ivs) < 10:
        return {"status": "ok", "available": False, "samples": len(ivs), "days": days,
                "message": "need at least 10 historical IV samples"}
    latest = (db.query(OIBiasTick)
                .filter(OIBiasTick.index_key == index.upper(),
                        OIBiasTick.atm_iv.isnot(None))
                .order_by(OIBiasTick.trading_date.desc(), OIBiasTick.minute.desc())
                .first())
    current = float(latest.atm_iv) if latest and latest.atm_iv is not None else None
    ivs_sorted = sorted(ivs)
    below = sum(1 for v in ivs_sorted if v <= current) if current is not None else 0
    pct = round(100.0 * below / len(ivs_sorted), 1) if current is not None else None
    verdict = ("EXPENSIVE" if pct is not None and pct >= 75
               else "CHEAP" if pct is not None and pct <= 25
               else "NORMAL" if pct is not None else None)
    return {"status": "ok", "available": True,
            "samples": len(ivs), "days": days,
            "current": current,
            "min": round(ivs_sorted[0], 2),
            "max": round(ivs_sorted[-1], 2),
            "mean": round(sum(ivs_sorted) / len(ivs_sorted), 2),
            "percentile": pct, "verdict": verdict}
