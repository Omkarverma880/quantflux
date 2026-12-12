"""
API routes for the Scalper (OI Lab → Scalper).

    GET  /desk                live dashboard — scores, signals, open trades, today's P&L
    GET  /config              the current settings
    POST /config              change settings (validated in research.scalper.config)
    POST /config/reset        back to defaults
    GET  /ledger              the exact-order audit ledger (paper or a backtest run)
    GET  /ledger.csv          CSV export of /ledger
    GET  /ledger.txt          Plain-text export of /ledger
    GET  /analytics           headline stats, equity curve, drawdown, daily P&L
    GET  /rejected            audit of signals that were rejected, with reasons
    POST /clear               delete this user's paper trades (requires explicit confirm)
    POST /backtest            start a backtest job
    GET  /backtest/{id}       poll a backtest job

All routes are per-user and never touch another user's data. No broker path exists here.
"""
from __future__ import annotations

import csv
import io
import math
import traceback
from functools import wraps

import numpy as np
from fastapi import APIRouter, Depends, Query
from fastapi.responses import Response
from pydantic import BaseModel
from sqlalchemy.orm import Session

from core.auth import login_required
from core.database import get_db
from core.logger import get_logger
from research.scalper import backtest as BT
from research.scalper import config as CFG
from research.scalper import engine as E

router = APIRouter()
logger = get_logger("api.scalper")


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


class ConfigReq(BaseModel):
    updates: dict = {}


class ClearReq(BaseModel):
    confirm: bool = False
    source: str = "paper"
    run_id: str | None = None


class BacktestReq(BaseModel):
    start: str
    end: str
    indices: list[str] = []
    overrides: dict = {}


# ── live desk ───────────────────────────────────────────────────────────

@router.get("/desk")
@safe("desk")
def desk(user_id: int = Depends(login_required), db: Session = Depends(get_db)):
    return E.today_snapshot(db, user_id)


@router.get("/config")
@safe("config_get")
def config_get(user_id: int = Depends(login_required), db: Session = Depends(get_db)):
    return {"status": "ok", "config": CFG.load(db, user_id)}


@router.post("/config")
@safe("config_set")
def config_set(req: ConfigReq, user_id: int = Depends(login_required),
               db: Session = Depends(get_db)):
    return {"status": "ok", "config": CFG.save(db, user_id, req.updates or {})}


@router.post("/config/reset")
@safe("config_reset")
def config_reset(user_id: int = Depends(login_required), db: Session = Depends(get_db)):
    return {"status": "ok", "config": CFG.reset(db, user_id)}


# ── ledger ──────────────────────────────────────────────────────────────

def _ledger_payload(db: Session, user_id: int, source: str,
                    run_id: str | None, index: str | None,
                    day_from: str | None, day_to: str | None,
                    limit: int) -> dict:
    return E.ledger(db, user_id, source=source, run_id=run_id,
                    day_from=day_from, day_to=day_to, index=index, limit=limit)


@router.get("/ledger")
@safe("ledger")
def ledger(source: str = "paper", run_id: str | None = None,
           index: str | None = None, day_from: str | None = None,
           day_to: str | None = None, limit: int = 2000,
           user_id: int = Depends(login_required),
           db: Session = Depends(get_db)):
    return {"status": "ok",
            **_ledger_payload(db, user_id, source, run_id, index, day_from, day_to, limit)}


def _format_cell(v):
    if v is None:
        return ""
    if isinstance(v, float):
        return f"{v:.2f}"
    return str(v)


@router.get("/ledger.csv")
def ledger_csv(source: str = "paper", run_id: str | None = None,
               index: str | None = None, day_from: str | None = None,
               day_to: str | None = None, limit: int = 10000,
               user_id: int = Depends(login_required),
               db: Session = Depends(get_db)):
    data = _ledger_payload(db, user_id, source, run_id, index, day_from, day_to, limit)
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(data["columns"])
    for row in data["rows"]:
        w.writerow([_format_cell(row.get(c)) for c in data["columns"]])
    return Response(content=buf.getvalue(), media_type="text/csv",
                    headers={"Content-Disposition":
                             "attachment; filename=scalper_ledger.csv"})


@router.get("/ledger.txt")
def ledger_txt(source: str = "paper", run_id: str | None = None,
               index: str | None = None, day_from: str | None = None,
               day_to: str | None = None, limit: int = 10000,
               user_id: int = Depends(login_required),
               db: Session = Depends(get_db)):
    data = _ledger_payload(db, user_id, source, run_id, index, day_from, day_to, limit)
    cols = data["columns"]
    widths = {c: max(len(c), 10) for c in cols}
    for row in data["rows"]:
        for c in cols:
            widths[c] = max(widths[c], len(_format_cell(row.get(c))))
    lines = []
    lines.append("  ".join(c.ljust(widths[c]) for c in cols))
    lines.append("  ".join("-" * widths[c] for c in cols))
    for row in data["rows"]:
        lines.append("  ".join(_format_cell(row.get(c)).ljust(widths[c]) for c in cols))
    return Response(content="\n".join(lines) + "\n", media_type="text/plain",
                    headers={"Content-Disposition":
                             "attachment; filename=scalper_ledger.txt"})


# ── analytics ───────────────────────────────────────────────────────────

@router.get("/analytics")
@safe("analytics")
def analytics(source: str = "paper", run_id: str | None = None,
              index: str | None = None, day_from: str | None = None,
              day_to: str | None = None,
              user_id: int = Depends(login_required),
              db: Session = Depends(get_db)):
    return {"status": "ok",
            **E.analytics(db, user_id, source=source, run_id=run_id,
                          index=index, day_from=day_from, day_to=day_to)}


@router.get("/rejected")
@safe("rejected")
def rejected(source: str = "paper", run_id: str | None = None, limit: int = 500,
             user_id: int = Depends(login_required), db: Session = Depends(get_db)):
    return {"status": "ok",
            "rows": E.rejected_signals(db, user_id, source=source, run_id=run_id, limit=limit)}


# ── clear ───────────────────────────────────────────────────────────────

@router.post("/clear")
@safe("clear")
def clear(req: ClearReq, user_id: int = Depends(login_required),
          db: Session = Depends(get_db)):
    if not req.confirm:
        raise ValueError("Set confirm=true to delete trades.")
    if req.source not in ("paper", "backtest"):
        raise ValueError("source must be paper or backtest")
    return {"status": "ok",
            **E.delete_trades(db, user_id, source=req.source, run_id=req.run_id)}


# ── backtest ────────────────────────────────────────────────────────────

@router.post("/backtest")
@safe("backtest")
def backtest(req: BacktestReq, user_id: int = Depends(login_required)):
    body = {"start": req.start, "end": req.end, "indices": req.indices or ["NIFTY"]}
    job_id = BT.start_job(user_id, body, req.overrides or {})
    return {"status": "ok", "job_id": job_id}


@router.get("/backtest/{job_id}")
@safe("backtest_job")
def backtest_job(job_id: str, user_id: int = Depends(login_required)):
    j = BT.get_job(job_id, user_id)
    if j is None:
        raise ValueError("no such backtest")
    return {"status": "ok", "job": j}
