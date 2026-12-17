"""
Kal Ka Trading Setup — API routes. Isolated from every existing route.

    GET  /snapshot?index=&date=            latest or exact date
    POST /snapshot/rebuild                 { index, date? }   recompute now
    GET  /levels?index=&date=              list published levels
    POST /levels                           { index, date, items[] } replace
    GET  /calendar                         list events
    POST /calendar                         { items[] } replace
    GET  /poll?index=&date=                read poll
    POST /poll                             { index, date, question, option_a, option_b }
    POST /poll/vote                        { index, date, choice: 'A'|'B' }
    POST /pattern-scan                     { index, rule }

All handlers are read-only against existing modules; they write only to the
three kal_setup_* tables and to the editable JSON files under DATA_DIR.
"""
from __future__ import annotations

import math
import traceback
from datetime import date, datetime, timedelta
from functools import wraps

import numpy as np
from fastapi import APIRouter, Depends, Body
from sqlalchemy.orm import Session

from core.auth import login_required
from core.database import get_db
from core.logger import get_logger
from research.kal_ka_setup import calendar as CAL
from research.kal_ka_setup import levels as LV
from research.kal_ka_setup import live as LIVE
from research.kal_ka_setup import paper_tracker as PT
from research.kal_ka_setup import pattern_scan as PS
from research.kal_ka_setup import snapshot as SN
from research.kal_ka_setup.models import KalSetupPoll

router = APIRouter()
logger = get_logger("api.kal_ka_setup")


def _json_safe(o):
    if isinstance(o, (np.floating, float)):
        o = float(o)
        return o if math.isfinite(o) else None
    if isinstance(o, np.integer):
        return int(o)
    if isinstance(o, np.bool_):
        return bool(o)
    if isinstance(o, dict):
        return {str(k): _json_safe(v) for k, v in o.items()}
    if isinstance(o, (list, tuple, set)):
        return [_json_safe(v) for v in o]
    if hasattr(o, "isoformat"):
        return o.isoformat()
    return o


def _safe(name):
    def deco(fn):
        @wraps(fn)
        def wrapper(*a, **k):
            try:
                out = fn(*a, **k)
                return _json_safe(out) if isinstance(out, (dict, list)) else out
            except ValueError as exc:
                return {"status": "error", "message": str(exc)[:300]}
            except Exception as exc:
                logger.error("%s failed: %s | %s", name, exc, traceback.format_exc())
                return {"status": "error",
                        "message": f"{name}: {type(exc).__name__} — {exc}"[:300]}
        return wrapper
    return deco


def _broker_or_none(db, user_id):
    try:
        from core.broker import get_user_broker
        return get_user_broker(db, user_id)
    except Exception:
        return None


# ── snapshot ────────────────────────────────────────────────────────────

@router.get("/snapshot")
@_safe("snapshot")
def get_snapshot(index: str = "NIFTY", date: str | None = None,
                 user_id: int = Depends(login_required),
                 db: Session = Depends(get_db)):
    """Return the cached snapshot for the given trading_date (tomorrow's date);
    if nothing is cached, build one on-demand using today's close."""
    if date:
        td = datetime.strptime(date, "%Y-%m-%d").date()
        payload = SN.load(db, user_id, td, index.upper())
        if payload:
            return {"status": "ok", "payload": payload, "source": "cache"}
    # no cache or no date → build fresh from today's close, store as tomorrow's plan
    broker = _broker_or_none(db, user_id)
    today = datetime.now().date()
    payload = SN.build(db, broker, user_id, today, index.upper())
    return {"status": "ok", "payload": payload, "source": "fresh"}


@router.post("/snapshot/rebuild")
@_safe("rebuild")
def rebuild(body: dict = Body(default={}),
            user_id: int = Depends(login_required),
            db: Session = Depends(get_db)):
    index = str((body or {}).get("index") or "NIFTY").upper()
    d_raw = (body or {}).get("date")
    computed_for = (datetime.strptime(d_raw, "%Y-%m-%d").date()
                    if d_raw else datetime.now().date())
    broker = _broker_or_none(db, user_id)
    payload = SN.build(db, broker, user_id, computed_for, index)
    return {"status": "ok", "payload": payload, "source": "fresh"}


# ── levels ──────────────────────────────────────────────────────────────

@router.get("/levels")
@_safe("levels")
def get_levels(index: str = "NIFTY", date: str | None = None,
               user_id: int = Depends(login_required),
               db: Session = Depends(get_db)):
    d = (datetime.strptime(date, "%Y-%m-%d").date()
         if date else datetime.now().date())
    return {"status": "ok", "items": LV.list_for(db, user_id, d, index.upper())}


@router.post("/levels")
@_safe("publish_levels")
def publish_levels(body: dict = Body(...),
                   user_id: int = Depends(login_required),
                   db: Session = Depends(get_db)):
    index = str(body.get("index") or "NIFTY").upper()
    d_raw = body.get("date")
    if not d_raw:
        raise ValueError("date required")
    d = datetime.strptime(d_raw, "%Y-%m-%d").date()
    items = body.get("items") or []
    return {"status": "ok",
            "items": LV.publish(db, user_id, d, index, items)}


# ── calendar ────────────────────────────────────────────────────────────

@router.get("/calendar")
@_safe("calendar_read")
def get_calendar(user_id: int = Depends(login_required)):
    return {"status": "ok", "items": CAL.read(),
            "upcoming": CAL.upcoming(hours=48)}


@router.post("/calendar")
@_safe("calendar_write")
def post_calendar(body: dict = Body(...),
                  user_id: int = Depends(login_required)):
    items = body.get("items") or []
    return {"status": "ok", "items": CAL.write(items)}


# ── poll ────────────────────────────────────────────────────────────────

@router.get("/poll")
@_safe("poll_read")
def get_poll(index: str = "NIFTY", date: str | None = None,
             user_id: int = Depends(login_required),
             db: Session = Depends(get_db)):
    d = (datetime.strptime(date, "%Y-%m-%d").date()
         if date else (datetime.now().date() + timedelta(days=1)))
    row = (db.query(KalSetupPoll)
             .filter(KalSetupPoll.user_id == user_id,
                     KalSetupPoll.index_key == index.upper(),
                     KalSetupPoll.for_date == d).first())
    if row is None:
        return {"status": "ok", "poll": None}
    return {"status": "ok", "poll": {
        "question": row.question, "option_a": row.option_a, "option_b": row.option_b,
        "votes_a": row.votes_a, "votes_b": row.votes_b,
        "my_vote": row.my_vote, "resolved": row.resolved,
    }}


@router.post("/poll")
@_safe("poll_set")
def set_poll(body: dict = Body(...),
             user_id: int = Depends(login_required),
             db: Session = Depends(get_db)):
    index = str(body.get("index") or "NIFTY").upper()
    d = datetime.strptime(body["date"], "%Y-%m-%d").date()
    q = str(body.get("question") or "")[:600]
    a = str(body.get("option_a") or "A")[:120]
    b = str(body.get("option_b") or "B")[:120]
    row = (db.query(KalSetupPoll)
             .filter(KalSetupPoll.user_id == user_id,
                     KalSetupPoll.index_key == index,
                     KalSetupPoll.for_date == d).first())
    if row is None:
        row = KalSetupPoll(user_id=user_id, index_key=index, for_date=d,
                            question=q, option_a=a, option_b=b,
                            votes_a=0, votes_b=0)
        db.add(row)
    else:
        row.question = q; row.option_a = a; row.option_b = b
    db.commit()
    return {"status": "ok"}


@router.post("/poll/vote")
@_safe("poll_vote")
def vote(body: dict = Body(...),
         user_id: int = Depends(login_required),
         db: Session = Depends(get_db)):
    index = str(body.get("index") or "NIFTY").upper()
    d = datetime.strptime(body["date"], "%Y-%m-%d").date()
    choice = str(body.get("choice") or "").upper()
    if choice not in ("A", "B"):
        raise ValueError("choice must be A or B")
    row = (db.query(KalSetupPoll)
             .filter(KalSetupPoll.user_id == user_id,
                     KalSetupPoll.index_key == index,
                     KalSetupPoll.for_date == d).first())
    if row is None:
        raise ValueError("no poll for this date — publish one first")
    if row.my_vote == choice:
        return {"status": "ok", "unchanged": True}
    if row.my_vote == "A":
        row.votes_a = max(0, (row.votes_a or 0) - 1)
    elif row.my_vote == "B":
        row.votes_b = max(0, (row.votes_b or 0) - 1)
    if choice == "A":
        row.votes_a = (row.votes_a or 0) + 1
    else:
        row.votes_b = (row.votes_b or 0) + 1
    row.my_vote = choice
    db.commit()
    return {"status": "ok", "votes_a": row.votes_a, "votes_b": row.votes_b,
            "my_vote": row.my_vote}


# ── Aaj Ka Setup — live intraday recommender ──────────────────────────

@router.get("/aaj")
@_safe("aaj")
def aaj(index: str = "NIFTY",
        user_id: int = Depends(login_required),
        db: Session = Depends(get_db)):
    """Live snapshot + trade recommendation for TODAY. Safe to poll every 20-30s."""
    broker = _broker_or_none(db, user_id)
    return {"status": "ok", "payload": LIVE.build(db, broker, user_id, index)}


@router.get("/aaj/log")
@_safe("aaj_log")
def aaj_log(index: str = "NIFTY",
            user_id: int = Depends(login_required),
            db: Session = Depends(get_db)):
    """Today's Aaj Ka Call log (paper-tracked) for the given index."""
    today = datetime.now().date()
    return {"status": "ok",
            "rows": PT.list_today(db, user_id, index.upper(), today),
            "totals": PT.totals_today(db, user_id, index.upper(), today)}


@router.get("/aaj/spot")
@_safe("aaj_spot")
def aaj_spot(index: str = "NIFTY",
             user_id: int = Depends(login_required),
             db: Session = Depends(get_db)):
    """Lightweight spot pulse for the live ticker — one broker get_ltp call,
    no chain/greeks/sections. Safe to poll every 1-2 seconds."""
    broker = _broker_or_none(db, user_id)
    return {"status": "ok", "payload": LIVE.spot_only(broker, index)}


@router.post("/aaj/log/mark-eod")
@_safe("aaj_mark_eod")
def aaj_mark_eod(body: dict = Body(default={}),
                 user_id: int = Depends(login_required),
                 db: Session = Depends(get_db)):
    """Close any still-open call as EOD. Explicit action from the UI."""
    index = str((body or {}).get("index") or "NIFTY").upper()
    today = datetime.now().date()
    return {"status": "ok", "closed": PT.mark_eod(db, user_id, index, today)}


# ── historical pattern scan ────────────────────────────────────────────

@router.post("/pattern-scan")
@_safe("pattern_scan")
def pattern_scan(body: dict = Body(...),
                 user_id: int = Depends(login_required)):
    index = str(body.get("index") or "NIFTY").upper()
    rule = body.get("rule") or {}
    years = int(body.get("years") or 5)
    return {"status": "ok", **PS.run(index, rule, years=years)}
