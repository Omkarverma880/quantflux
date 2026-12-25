"""REST API for Equity Auto Trade. All endpoints under /api/equity-autotrade."""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

from core.auth import login_required
from core.broker import get_user_broker
from core.database import get_db
from core.logger import get_logger

from research.equity_autotrade import config as CFG
from research.equity_autotrade import service as SV

router = APIRouter()
logger = get_logger("api.equity_autotrade")


def _broker_for(db: Session, user_id: int):
    try:
        from core.auth import UserZerodhaAuth
        if UserZerodhaAuth.is_authenticated(db, user_id):
            return get_user_broker(db, user_id)
    except Exception:
        return None
    return None


# ── config ────────────────────────────────────────────────────────────
class ConfigPayload(BaseModel):
    running: bool | None = None
    capital_per_trade: float | None = None
    target_pct: float | None = None
    stop_pct: float | None = None
    charges_per_trade: float | None = None
    entry_score: float | None = None
    exit_score: float | None = None
    max_signal_age_min: int | None = None
    entry_from_min: int | None = None
    entry_cutoff_min: int | None = None
    squareoff_min: int | None = None
    max_open_per_symbol: int | None = None
    max_open_total: int | None = None
    product: str | None = None


@router.get("/config")
async def config_get(user_id: int = Depends(login_required),
                     db: Session = Depends(get_db)):
    return {"status": "ok", "config": CFG.load(db, user_id),
            "defaults": CFG.DEFAULT_CONFIG}


@router.post("/config")
async def config_save(payload: ConfigPayload,
                      user_id: int = Depends(login_required),
                      db: Session = Depends(get_db)):
    cfg = CFG.save(db, user_id, payload.model_dump(exclude_none=True))
    return {"status": "ok", "config": cfg}


# ── per-symbol preferences (paper / live flags) ───────────────────────
class PrefPayload(BaseModel):
    symbol: str
    exchange: str | None = "NSE"
    paper_enabled: bool | None = None
    live_enabled: bool | None = None


@router.get("/prefs")
async def prefs_get(user_id: int = Depends(login_required),
                    db: Session = Depends(get_db)):
    return {"status": "ok", "rows": SV.prefs_get(db, user_id)}


@router.post("/prefs")
async def prefs_set(payload: PrefPayload,
                    user_id: int = Depends(login_required),
                    db: Session = Depends(get_db)):
    row = SV.prefs_set(db, user_id, payload.symbol,
                       exchange=payload.exchange or "NSE",
                       paper_enabled=payload.paper_enabled,
                       live_enabled=payload.live_enabled)
    return {"status": "ok", "row": row}


# ── live desk & ledger ────────────────────────────────────────────────
@router.get("/desk")
async def desk(user_id: int = Depends(login_required),
               db: Session = Depends(get_db)):
    return SV.desk(db, user_id)


@router.get("/ledger")
async def ledger(day_from: Optional[str] = None, day_to: Optional[str] = None,
                 mode: Optional[str] = None, limit: int = 500,
                 user_id: int = Depends(login_required),
                 db: Session = Depends(get_db)):
    return SV.ledger(db, user_id, day_from=day_from, day_to=day_to,
                     mode=mode, limit=limit)


@router.get("/events/{position_id}")
async def events(position_id: int,
                 user_id: int = Depends(login_required),
                 db: Session = Depends(get_db)):
    return {"status": "ok", "events": SV.events_for(db, user_id, position_id)}


@router.post("/positions/{position_id}/squareoff")
async def squareoff(position_id: int,
                    user_id: int = Depends(login_required),
                    db: Session = Depends(get_db)):
    broker = _broker_for(db, user_id)
    res = SV.manual_squareoff(db, user_id, position_id, broker)
    if not res.get("ok"):
        raise HTTPException(status_code=400, detail=res.get("why") or "squareoff failed")
    return {"status": "ok", "position": res["position"]}


@router.post("/tick")
async def tick_now(user_id: int = Depends(login_required),
                   db: Session = Depends(get_db)):
    broker = _broker_for(db, user_id)
    SV._user_last_tick[user_id] = 0.0
    return SV.tick(db, user_id, broker)
