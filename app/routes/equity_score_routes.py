"""
REST API for Equity X-Ray.

All endpoints live under /api/equity-score. No existing route is renamed or touched.
"""
from __future__ import annotations

from datetime import date
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

from core.auth import login_required
from core.broker import get_user_broker
from core.database import get_db
from core.logger import get_logger

from research.equity_score import service as SV

router = APIRouter()
logger = get_logger("api.equity_score")


class WatchAddPayload(BaseModel):
    symbol: str
    exchange: str | None = "NSE"
    display_name: str | None = None


class WatchTogglePayload(BaseModel):
    enabled: bool


class ConfigPayload(BaseModel):
    running: bool | None = None
    cadence_s: int | None = None
    live_hours_only: bool | None = None


def _broker_for(db: Session, user_id: int):
    try:
        from core.auth import UserZerodhaAuth
        if UserZerodhaAuth.is_authenticated(db, user_id):
            return get_user_broker(db, user_id)
    except Exception:
        return None
    return None


@router.get("/meta")
async def meta(user_id: int = Depends(login_required), db: Session = Depends(get_db)):
    """Metadata + component descriptors for the UI."""
    from research.equity_score.components import COMPONENTS
    return {
        "status": "ok",
        "config": SV.config_get(db, user_id),
        "components": [{"name": n, "weight": w} for n, _, w in COMPONENTS],
        "labels": [
            {"name": "Strong Bullish", "min":  35, "max":  101},
            {"name": "Bullish",        "min":  12, "max":   35},
            {"name": "Neutral",        "min": -12, "max":   12},
            {"name": "Bearish",        "min": -35, "max":  -12},
            {"name": "Strong Bearish", "min": -101, "max": -35},
        ],
        "market_open": SV.is_market_open(),
    }


# ── watchlist ────────────────────────────────────────────────────────
@router.get("/watchlist")
async def watchlist_list(user_id: int = Depends(login_required),
                         db: Session = Depends(get_db)):
    return {"status": "ok", "rows": SV.watchlist_get(db, user_id)}


@router.post("/watchlist")
async def watchlist_add(payload: WatchAddPayload,
                        user_id: int = Depends(login_required),
                        db: Session = Depends(get_db)):
    try:
        row = SV.watchlist_add(db, user_id, payload.symbol,
                               exchange=payload.exchange or "NSE",
                               display_name=payload.display_name)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"status": "ok", "row": row}


@router.delete("/watchlist/{entry_id}")
async def watchlist_delete(entry_id: int,
                           user_id: int = Depends(login_required),
                           db: Session = Depends(get_db)):
    ok = SV.watchlist_remove(db, user_id, entry_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Watchlist entry not found")
    return {"status": "ok"}


@router.post("/watchlist/{entry_id}/toggle")
async def watchlist_toggle(entry_id: int, payload: WatchTogglePayload,
                           user_id: int = Depends(login_required),
                           db: Session = Depends(get_db)):
    row = SV.watchlist_toggle(db, user_id, entry_id, payload.enabled)
    if row is None:
        raise HTTPException(status_code=404, detail="Watchlist entry not found")
    return {"status": "ok", "row": row}


# ── config ───────────────────────────────────────────────────────────
@router.get("/config")
async def config_get(user_id: int = Depends(login_required),
                     db: Session = Depends(get_db)):
    return {"status": "ok", "config": SV.config_get(db, user_id)}


@router.post("/config")
async def config_save(payload: ConfigPayload,
                      user_id: int = Depends(login_required),
                      db: Session = Depends(get_db)):
    cfg = SV.config_save(db, user_id, payload.model_dump(exclude_none=True))
    return {"status": "ok", "config": cfg}


# ── reads ────────────────────────────────────────────────────────────
@router.get("/latest")
async def latest(user_id: int = Depends(login_required),
                 db: Session = Depends(get_db)):
    return SV.latest(db, user_id)


@router.get("/history/{symbol}")
async def history(symbol: str, day: Optional[str] = None,
                  user_id: int = Depends(login_required),
                  db: Session = Depends(get_db)):
    d = None
    if day:
        try:
            d = date.fromisoformat(day)
        except ValueError:
            raise HTTPException(status_code=400, detail="day must be YYYY-MM-DD")
    return SV.history(db, user_id, symbol, day=d)


@router.post("/tick")
async def tick_now(user_id: int = Depends(login_required),
                   db: Session = Depends(get_db)):
    """Force a refresh (ignoring the per-user rate limit). Used by the UI's Refresh button."""
    broker = _broker_for(db, user_id)
    # bypass rate-limit: pretend the last tick was long ago
    SV._user_last_tick[user_id] = 0.0
    return SV.tick(db, user_id, broker)
