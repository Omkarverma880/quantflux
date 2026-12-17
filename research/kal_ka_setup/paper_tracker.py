"""
Aaj Ka Call — paper tracker.

Runs inside ``live.build()``. On every call it:

  1. Finds the OPEN row (if any) for today/(user, index). Updates its running
     peak/trough/last premium and poll count. If the premium has hit SL or TGT
     it closes the row as LOSS or WIN.
  2. Compares the fresh recommendation's (verdict, direction, strike) to that
     open row. If they differ — a call flip — closes the open row as FLIPPED
     and opens a new one.
  3. If no open row exists and the fresh recommendation is TRADE, opens one.
  4. If the fresh recommendation is WAIT, no new row is opened; any open row
     keeps running (price can still hit its SL/TGT).

Returns a small dict the live composer can show above the Today's Calls panel:
    {"open_id": int|None, "new": bool, "flipped": bool, "closed": "WIN"/"LOSS"/"FLIPPED"/None}

Nothing in this module places orders or calls the broker outside the premium
resolver that was already built for the Scalper.
"""
from __future__ import annotations

from datetime import date, datetime
from typing import Optional

from core.logger import get_logger
from research.kal_ka_setup.models import KalAajCallLog

logger = get_logger("research.kal_ka_setup.paper_tracker")


def _open_row(db, user_id: int, index: str, today: date) -> Optional[KalAajCallLog]:
    return (db.query(KalAajCallLog)
              .filter(KalAajCallLog.user_id == user_id,
                      KalAajCallLog.index_key == index.upper(),
                      KalAajCallLog.trading_date == today,
                      KalAajCallLog.result == "OPEN")
              .order_by(KalAajCallLog.id.desc()).first())


def _same_call(row: KalAajCallLog, rec: dict) -> bool:
    if rec.get("verdict") != "TRADE":
        return False
    return (row.direction == rec.get("direction")
            and (row.strike or 0) == int(rec.get("strike") or 0))


def _premium_now(broker, index: str, rec: dict, row: KalAajCallLog) -> Optional[float]:
    """Try the recommendation's own 'premium' first (freshly fetched by chain);
    fall back to a live quote on the row's option symbol."""
    px = rec.get("premium")
    if px is not None:
        try:
            return float(px)
        except Exception:
            pass
    try:
        from research.scalper import premium as PX
        if row.option_symbol:
            return PX.live_quote(broker, row.option_symbol, "NFO")
    except Exception:
        pass
    return None


def _check_exit(row: KalAajCallLog, px: float) -> Optional[str]:
    """Return 'WIN' / 'LOSS' if the row's SL or TGT has been touched by px."""
    if row.tgt_premium is not None and px >= float(row.tgt_premium):
        return "WIN"
    if row.sl_premium is not None and px <= float(row.sl_premium):
        return "LOSS"
    return None


def _close(row: KalAajCallLog, result: str, last_px: Optional[float]) -> None:
    row.result = result
    row.closed_at = datetime.utcnow()
    if last_px is not None:
        row.last_premium = float(last_px)
        if row.entry_premium is not None:
            row.net_premium_pts = round(float(last_px) - float(row.entry_premium), 2)


def _open_new(db, user_id: int, index: str, today: date, rec: dict) -> KalAajCallLog:
    row = KalAajCallLog(
        user_id=user_id, index_key=index.upper(), trading_date=today,
        verdict=rec.get("verdict") or "TRADE",
        direction=rec.get("direction"),
        strike=int(rec.get("strike")) if rec.get("strike") is not None else None,
        moneyness=rec.get("moneyness"),
        dte=int(rec.get("dte")) if rec.get("dte") is not None else None,
        entry_premium=rec.get("premium"),
        sl_premium=rec.get("sl_premium"), tgt_premium=rec.get("tgt_premium"),
        sl_index=rec.get("sl_index"), tgt_index=rec.get("tgt_index"),
        rr=rec.get("rr"),
        bias=rec.get("bias"), score=rec.get("score"),
        factors=rec.get("factors") or [],
        peak_premium=rec.get("premium"), trough_premium=rec.get("premium"),
        last_premium=rec.get("premium"),
        result="OPEN", poll_count=1)
    db.add(row)
    db.commit()
    return row


def tick(db, broker, user_id: int, index: str, today: date, rec: dict) -> dict:
    """Entry point called by live.build() on every refresh."""
    out = {"open_id": None, "new": False, "flipped": False, "closed": None}
    try:
        row = _open_row(db, user_id, index, today)
    except Exception as exc:
        logger.debug("paper tracker _open_row failed: %s", exc)
        return out

    verdict = rec.get("verdict") or "WAIT"

    if row is not None:
        # Update running stats on the open row.
        px = _premium_now(broker, index, rec, row)
        if px is not None:
            row.last_premium = float(px)
            row.peak_premium = max(float(row.peak_premium or px), float(px))
            row.trough_premium = min(float(row.trough_premium or px), float(px))
            row.poll_count = (row.poll_count or 0) + 1
            # Did the running premium hit SL or TGT?
            hit = _check_exit(row, float(px))
            if hit:
                _close(row, hit, px)
                db.commit()
                out["closed"] = hit
                row = None            # fall through to possibly open a fresh one
        # If still open and the fresh call is a DIFFERENT TRADE, flip it.
        if row is not None and verdict == "TRADE" and not _same_call(row, rec):
            _close(row, "FLIPPED", px)
            db.commit()
            out["flipped"] = True
            out["closed"] = out["closed"] or "FLIPPED"
            row = None

    # No open row (or just closed): open a new one if the fresh call is TRADE.
    if row is None and verdict == "TRADE":
        try:
            new_row = _open_new(db, user_id, index, today, rec)
            out["open_id"] = new_row.id
            out["new"] = True
        except Exception as exc:
            logger.warning("paper tracker open failed: %s", exc)
            db.rollback()
    elif row is not None:
        out["open_id"] = row.id

    return out


# ── read helpers for the UI ────────────────────────────────────────────

def list_today(db, user_id: int, index: str, today: date) -> list[dict]:
    rows = (db.query(KalAajCallLog)
              .filter(KalAajCallLog.user_id == user_id,
                      KalAajCallLog.index_key == index.upper(),
                      KalAajCallLog.trading_date == today)
              .order_by(KalAajCallLog.id.desc()).all())
    return [_serialize(r) for r in rows]


def totals_today(db, user_id: int, index: str, today: date) -> dict:
    rows = list_today(db, user_id, index, today)
    if not rows:
        return {"count": 0, "wins": 0, "losses": 0, "flipped": 0,
                "open": 0, "net_premium_pts": 0.0}
    wins = sum(1 for r in rows if r["result"] == "WIN")
    losses = sum(1 for r in rows if r["result"] == "LOSS")
    flipped = sum(1 for r in rows if r["result"] == "FLIPPED")
    opened = sum(1 for r in rows if r["result"] == "OPEN")
    net = sum((r.get("net_premium_pts") or 0.0) for r in rows if r.get("net_premium_pts"))
    return {"count": len(rows), "wins": wins, "losses": losses,
            "flipped": flipped, "open": opened,
            "net_premium_pts": round(net, 2)}


def mark_eod(db, user_id: int, index: str, today: date) -> int:
    """Close any still-open row as EOD. Called from the UI via a route."""
    rows = (db.query(KalAajCallLog)
              .filter(KalAajCallLog.user_id == user_id,
                      KalAajCallLog.index_key == index.upper(),
                      KalAajCallLog.trading_date == today,
                      KalAajCallLog.result == "OPEN").all())
    for r in rows:
        _close(r, "EOD", r.last_premium)
    db.commit()
    return len(rows)


def _serialize(r: KalAajCallLog) -> dict:
    return {
        "id": r.id, "index": r.index_key,
        "trading_date": r.trading_date.isoformat() if r.trading_date else None,
        "opened_at": r.opened_at.isoformat() if r.opened_at else None,
        "closed_at": r.closed_at.isoformat() if r.closed_at else None,
        "verdict": r.verdict, "direction": r.direction,
        "strike": r.strike, "moneyness": r.moneyness, "dte": r.dte,
        "entry_premium": r.entry_premium,
        "sl_premium": r.sl_premium, "tgt_premium": r.tgt_premium,
        "sl_index": r.sl_index, "tgt_index": r.tgt_index, "rr": r.rr,
        "bias": r.bias, "score": r.score, "factors": r.factors or [],
        "peak_premium": r.peak_premium, "trough_premium": r.trough_premium,
        "last_premium": r.last_premium,
        "result": r.result, "net_premium_pts": r.net_premium_pts,
        "poll_count": r.poll_count,
    }
