"""
Anchored VWAP (Yesterday 1PM) — API routes.

    GET  /meta            indices available, default config, store coverage
    POST /backtest        run backtest with the given config, return trades + summary

Isolated — reads only stored spot OHLCV, writes nothing, no new DB tables.
"""
from __future__ import annotations

import math
import traceback
from functools import wraps

import numpy as np
from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from sqlalchemy.orm import Session

from core.auth import login_required
from core.database import get_db
from core.logger import get_logger
from research.anchored_vwap import config as CFG
from research.anchored_vwap import engine as E

router = APIRouter()
logger = get_logger("api.anchored_vwap")


class ConfigReq(BaseModel):
    updates: dict = {}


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


class BacktestReq(BaseModel):
    start: str
    end: str
    index: str = "NIFTY"
    anchor_hour: int = Field(13, ge=9, le=15)
    anchor_minute: int = Field(0, ge=0, le=59)
    entry_threshold_bps: float = Field(5.0, ge=0, le=1000)
    direction: str = "both"
    stop_pts: float = Field(40.0, ge=1, le=10000)
    target_pts: float = Field(80.0, ge=1, le=10000)
    max_hold_mins: int = Field(90, ge=1, le=375)
    entry_from: int = Field(9 * 60 + 20, ge=9 * 60 + 15, le=15 * 60 + 29)
    entry_cutoff: int = Field(15 * 60, ge=9 * 60 + 15, le=15 * 60 + 29)
    squareoff: int = Field(15 * 60 + 20, ge=10 * 60, le=15 * 60 + 29)
    max_trades_per_day: int = Field(2, ge=1, le=10)
    cost_pts: float = Field(1.0, ge=0, le=100)
    slippage_pts: float = Field(0.5, ge=0, le=100)


@router.get("/meta")
@safe("meta")
def meta(user_id: int = Depends(login_required)):
    return {"status": "ok", **E.meta()}


@router.get("/config")
@safe("config_get")
def config_get(user_id: int = Depends(login_required), db: Session = Depends(get_db)):
    cfg = CFG.load(db, user_id)
    return {"status": "ok", "config": cfg, "modes": CFG.modes(cfg)}


@router.post("/config")
@safe("config_set")
def config_set(req: ConfigReq, user_id: int = Depends(login_required),
               db: Session = Depends(get_db)):
    cfg = CFG.save(db, user_id, req.updates or {})
    return {"status": "ok", "config": cfg, "modes": CFG.modes(cfg)}


@router.post("/backtest")
@safe("backtest")
def backtest(req: BacktestReq, user_id: int = Depends(login_required)):
    cfg = E.Config(
        start=req.start, end=req.end, index=req.index,
        anchor_hour=req.anchor_hour, anchor_minute=req.anchor_minute,
        entry_threshold_bps=req.entry_threshold_bps, direction=req.direction,
        stop_pts=req.stop_pts, target_pts=req.target_pts,
        max_hold_mins=req.max_hold_mins, entry_from=req.entry_from,
        entry_cutoff=req.entry_cutoff, squareoff=req.squareoff,
        max_trades_per_day=req.max_trades_per_day,
        cost_pts=req.cost_pts, slippage_pts=req.slippage_pts,
    )
    return E.run(cfg)
