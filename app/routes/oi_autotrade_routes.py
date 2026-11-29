"""
API routes for the OI bias auto-trader (OI Lab → Auto Trade).

    GET  /desk                    config, gates, today's signals, open positions, attention
    POST /config                  change settings; mode is paper/live and stays as set
    GET  /positions               history, optionally for one date
    POST /positions/{id}/squareoff  manual exit: cancels that position's GTT, then sells it
    POST /backtest                start a backtest job
    GET  /backtest/{job_id}       poll it

A live order needs the desk in live mode AND the app out of paper mode AND the risk fence
down. That check lives in ``research.oi_autotrade.engine._live_allowed``; nothing here
bypasses it. Nothing in the OI Lab itself is changed by these routes.
"""
from __future__ import annotations

import math
import threading
import time
import traceback
import uuid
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
from research.oi_autotrade import backtest as BT
from research.oi_autotrade import config as CFG
from research.oi_autotrade import engine as E

router = APIRouter()
logger = get_logger("api.oi_autotrade")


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


class RunReq(BaseModel):
    config: dict = {}


@router.get("/desk")
@safe("desk")
def desk(user_id: int = Depends(login_required), db: Session = Depends(get_db)):
    return E.dashboard(db, user_id, _broker(db, user_id))


@router.post("/config")
@safe("config")
def config(req: ConfigReq, user_id: int = Depends(login_required),
           db: Session = Depends(get_db)):
    before = CFG.modes(CFG.load(db, user_id))
    after_cfg = CFG.save(db, user_id, req.updates or {})
    after = CFG.modes(after_cfg)
    for idx in CFG.INDICES:
        if before[idx] != after[idx]:
            logger.warning("oi autotrade: user %s switched %s %s -> %s",
                           user_id, idx, before[idx], after[idx])
    after = after_cfg
    return {"status": "ok", "config": after}


@router.get("/positions")
@safe("positions")
def positions(day: str | None = None, limit: int = 200,
              user_id: int = Depends(login_required), db: Session = Depends(get_db)):
    if day:
        date.fromisoformat(day)
    return E.history(db, user_id, day, limit)


@router.post("/positions/{pos_id}/squareoff")
@safe("squareoff")
def squareoff(pos_id: int, user_id: int = Depends(login_required),
              db: Session = Depends(get_db)):
    return {"status": "ok", **E.ENGINE.square_off(db, user_id, _broker(db, user_id), pos_id)}


# ── backtest jobs ───────────────────────────────────────────────────────────
_jobs: dict[str, dict] = {}
_jobs_lock = threading.Lock()
MAX_JOBS = 20


def _build_cfg(c: dict) -> BT.Config:
    start, end = str(c.get("start", "")), str(c.get("end", ""))
    date.fromisoformat(start), date.fromisoformat(end)
    idx = tuple(i.upper() for i in (c.get("indices") or ["NIFTY"]) if i.upper() in CFG.INDICES)
    if not idx:
        raise ValueError("choose NIFTY, SENSEX or both")
    src = str(c.get("score_source", "auto")).lower()
    if src not in ("tape", "rebuilt", "auto"):
        raise ValueError("score source must be tape, rebuilt or auto")
    cl = CFG.clean({k: c[k] for k in ("call_threshold", "put_threshold", "entry_from",
                                      "entry_until", "squareoff", "target_multiple",
                                      "expiry_kind") if k in c})
    lots = {k.upper(): max(1, min(int(v), 50)) for k, v in (c.get("lots") or {}).items()}
    itm = {}
    for k, v in (c.get("itm_points") or {}).items():
        k, v = k.upper(), int(v)
        if k in CFG.ITM_POINTS and v not in CFG.ITM_POINTS[k]:
            raise ValueError(f"{k} strike must be ATM or ITM "
                             f"{', '.join(str(x) for x in CFG.ITM_POINTS[k] if x)}")
        itm[k] = v
    lot_size = {k.upper(): max(1, min(int(v), 5000)) for k, v in (c.get("lot_size") or {}).items()}
    return BT.Config(
        start=start, end=end, indices=idx, score_source=src,
        call_threshold=cl.get("call_threshold", 40.0),
        put_threshold=cl.get("put_threshold", -40.0),
        entry_from=cl.get("entry_from", 600), entry_until=cl.get("entry_until", 915),
        squareoff=cl.get("squareoff", 915),
        target_multiple=cl.get("target_multiple", 2.0),
        expiry_kind=cl.get("expiry_kind", "weekly"),
        itm_points={**{"NIFTY": 0, "SENSEX": 0}, **itm},
        lots={**{"NIFTY": 1, "SENSEX": 1}, **lots},
        lot_size={**BT.LOT_SIZE, **lot_size},
        slippage_pts=max(0.0, min(float(c.get("slippage_pts", 0.5)), 20.0)),
        with_fidelity=bool(c.get("with_fidelity", True)),
    )


def _run_job(job_id: str, cfg: BT.Config) -> None:
    from core.database import SessionLocal
    db = SessionLocal()
    job = _jobs[job_id]

    def progress(msg):
        job["progress"] = msg

    try:
        job["result"] = json_safe(BT.run(cfg, db=db, progress=progress))
        job["status"] = "done"
    except Exception as exc:
        logger.error("backtest job %s failed: %s | %s", job_id, exc, traceback.format_exc())
        job["status"] = "error"
        job["message"] = f"{type(exc).__name__}: {exc}"[:300]
    finally:
        job["finished_at"] = time.time()
        db.close()


@router.post("/backtest")
@safe("backtest")
def backtest(req: RunReq, user_id: int = Depends(login_required)):
    cfg = _build_cfg(dict(req.config or {}))
    job_id = uuid.uuid4().hex[:12]
    with _jobs_lock:
        # keep memory bounded: drop the oldest finished jobs
        done = sorted((j for j in _jobs.values() if j["status"] != "running"),
                      key=lambda j: j["started_at"])
        for j in done[: max(0, len(_jobs) - MAX_JOBS + 1)]:
            _jobs.pop(j["id"], None)
        _jobs[job_id] = {"id": job_id, "user_id": user_id, "status": "running",
                         "progress": "starting", "started_at": time.time()}
    threading.Thread(target=_run_job, args=(job_id, cfg), daemon=True).start()
    return {"status": "ok", "job_id": job_id}


@router.get("/backtest/{job_id}")
@safe("backtest_job")
def backtest_job(job_id: str, user_id: int = Depends(login_required)):
    j = _jobs.get(job_id)
    if j is None or j["user_id"] != user_id:
        raise ValueError("no such backtest")
    out = {k: v for k, v in j.items() if k != "user_id"}
    out["elapsed_s"] = round((j.get("finished_at") or time.time()) - j["started_at"], 1)
    return {"status": "ok", "job": out}
