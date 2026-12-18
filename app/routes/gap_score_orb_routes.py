"""
API routes for the Gap + Score + 5-min ORB strategy.

    GET  /desk                desk status, config, gates, today's per-index sessions
    GET  /config              current config
    POST /config              merge-update config
    GET  /sessions?days=30    recent sessions (across all three indices)
    GET  /trades?days=30      recent filled trades
    POST /tick                force one engine pass (idempotent)
    POST /trade/{id}/squareoff  manual exit for one OPEN trade
    POST /kill                flip the kill switch

Nothing in OI Lab, Auto Trade, Scalper or Kal Ka Setup is touched.
"""
from __future__ import annotations

import math
import traceback
from datetime import date, timedelta
from functools import wraps

import numpy as np
from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy.orm import Session

from core.auth import login_required
from core.broker import get_user_broker
from core.database import get_db
from core.logger import get_logger
from research.gap_score_orb import config as CFG
from research.gap_score_orb import engine as E
from research.gap_score_orb import backtest as BT
from research.gap_score_orb import models as _gso_models  # noqa: F401 — table registration

router = APIRouter()
logger = get_logger("api.gap_score_orb")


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


class ConfigReq(BaseModel):
    updates: dict = {}


class KillReq(BaseModel):
    on: bool = False
    reason: str = ""


@router.get("/desk")
@safe("desk")
def desk(db: Session = Depends(get_db), user_id: int = Depends(login_required)):
    cfg = CFG.load(db, user_id)
    broker = _broker(db, user_id)
    status = E.ENGINE.tick(db, user_id, broker)
    summary = E.ENGINE.summarize(db, user_id)
    gates = E.app_gates(user_id)
    return {
        "status": "ok",
        "payload": {
            "config": cfg,
            "gates": gates,
            "status": status,
            "today": summary,
        },
    }


@router.get("/config")
@safe("config-get")
def config_get(db: Session = Depends(get_db), user_id: int = Depends(login_required)):
    return {"status": "ok", "config": CFG.load(db, user_id),
            "indices": list(CFG.INDICES),
            "modes": list(CFG.MODES),
            "products": list(CFG.PRODUCTS),
            "expiry_kinds": list(CFG.EXPIRY_KINDS),
            "itm_points": {k: list(v) for k, v in CFG.ITM_POINTS.items()}}


@router.post("/config")
@safe("config-save")
def config_save(req: ConfigReq, db: Session = Depends(get_db),
                user_id: int = Depends(login_required)):
    saved = CFG.save(db, user_id, req.updates or {})
    return {"status": "ok", "config": saved}


@router.post("/kill")
@safe("kill-switch")
def kill(req: KillReq, db: Session = Depends(get_db),
         user_id: int = Depends(login_required)):
    saved = CFG.save(db, user_id,
                     {"kill_switch": bool(req.on),
                      "kill_reason": req.reason or ""})
    return {"status": "ok", "kill_switch": saved["kill_switch"],
            "kill_reason": saved["kill_reason"]}


@router.post("/tick")
@safe("tick")
def tick(db: Session = Depends(get_db), user_id: int = Depends(login_required)):
    broker = _broker(db, user_id)
    return {"status": "ok", "payload": E.ENGINE.tick(db, user_id, broker)}


@router.get("/sessions")
@safe("sessions")
def sessions(days: int = Query(30, ge=1, le=120),
             db: Session = Depends(get_db),
             user_id: int = Depends(login_required)):
    from research.gap_score_orb.models import GsoSession
    since = date.today() - timedelta(days=int(days))
    rows = (db.query(GsoSession)
              .filter(GsoSession.user_id == user_id,
                      GsoSession.trading_date >= since)
              .order_by(GsoSession.trading_date.desc(),
                        GsoSession.index_key.asc()).all())
    return {"status": "ok", "rows": [{
        "id": r.id, "index": r.index_key,
        "trading_date": r.trading_date.isoformat(),
        "state": r.state, "outcome": r.outcome,
        "prev_close": r.prev_close, "today_open": r.today_open,
        "gap_points": r.gap_points, "gap_regime": r.gap_regime,
        "orh": r.orh, "orl": r.orl,
        "score_close": r.score_close, "score_regime": r.score_regime,
        "direction": r.direction,
        "breakout_minute": r.breakout_minute, "breakout_spot": r.breakout_spot,
        "note": r.note,
    } for r in rows]}


@router.get("/trades")
@safe("trades")
def trades(days: int = Query(30, ge=1, le=120),
           db: Session = Depends(get_db),
           user_id: int = Depends(login_required)):
    from research.gap_score_orb.models import GsoTrade
    since = date.today() - timedelta(days=int(days))
    rows = (db.query(GsoTrade)
              .filter(GsoTrade.user_id == user_id,
                      GsoTrade.trading_date >= since)
              .order_by(GsoTrade.trading_date.desc(),
                        GsoTrade.id.desc()).all())
    return {"status": "ok", "rows": [E.ENGINE._trade_summary(r) for r in rows]}


@router.post("/trade/{trade_id}/squareoff")
@safe("manual-squareoff")
def manual_sqoff(trade_id: int, db: Session = Depends(get_db),
                 user_id: int = Depends(login_required)):
    broker = _broker(db, user_id)
    return E.ENGINE.manual_squareoff(db, user_id, broker, trade_id)


@router.post("/session/{index}/reset")
@safe("reset-invalid-session")
def reset_session(index: str, db: Session = Depends(get_db),
                  user_id: int = Depends(login_required)):
    """Reset today's session for ``index`` back to WAIT_FOR_SESSION if it is
    stuck in an INVALID state, then run one tick so the data-source chain
    is re-tried right away. Safe: refuses if a trade is already open on it."""
    broker = _broker(db, user_id)
    return E.ENGINE.reset_invalid_session(db, user_id, broker, index.upper())


# ── backtest ────────────────────────────────────────────────────────────

class BacktestReq(BaseModel):
    start: str
    end: str
    indices: list[str] = []
    per_index: dict = {}
    entry_cutoff_min: int = 14 * 60 + 50
    squareoff_min: int = 15 * 60 + 15
    cost_per_unit_inr: float = 1.5
    async_job: bool = False      # True = background job + poll; False = synchronous


@router.post("/backtest")
@safe("backtest")
def backtest(req: BacktestReq, user_id: int = Depends(login_required)):
    body = {"start": req.start, "end": req.end,
            "indices": req.indices or ["NIFTY", "SENSEX"],
            "per_index": req.per_index or {},
            "entry_cutoff_min": req.entry_cutoff_min,
            "squareoff_min": req.squareoff_min,
            "cost_per_unit_inr": req.cost_per_unit_inr}
    if req.async_job:
        job_id = BT.start_job(user_id, body)
        return {"status": "ok", "job_id": job_id, "async": True}
    result = BT.run(body)
    return {"status": "ok", "result": result, "async": False}


@router.get("/backtest/{job_id}")
@safe("backtest-job")
def backtest_job(job_id: str, user_id: int = Depends(login_required)):
    j = BT.get_job(job_id, user_id)
    if j is None:
        raise ValueError("no such backtest")
    return {"status": "ok", "job": j}
