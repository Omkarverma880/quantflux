"""
The workspace list itself — add, edit and remove the stocks you are researching.

Pure database access: no broker calls, no market data, so the list always loads even when
Zerodha is disconnected (prices simply arrive empty).
"""
from __future__ import annotations

import re
from datetime import date, datetime, timezone
from typing import Optional

from core.logger import get_logger
from sqlalchemy.orm.attributes import flag_modified

from core.models import MyEquityStock
from research.my_equity import levels as LV

logger = get_logger("research.my_equity.store")

MAX_STOCKS = 500
MAX_LEVELS = LV.MAX_LEVELS
CATEGORIES = ("INVESTMENT", "SWING", "FNO")
_SYMBOL_RE = re.compile(r"^[A-Z0-9&\-\.]{1,32}$")


def clean_category(raw) -> str:
    c = str(raw or "SWING").strip().upper().replace(" ", "_").replace("&", "")
    if c.startswith("INVEST"):
        return "INVESTMENT"
    if c in ("FNO", "FO", "FUTURESOPTIONS", "OPTIONS", "DERIVATIVE", "DERIVATIVES"):
        return "FNO"
    return "SWING"


def clean_symbol(raw: str) -> str:
    s = (raw or "").strip().upper()
    if not _SYMBOL_RE.match(s):
        raise ValueError(f"'{raw}' is not a valid trading symbol")
    return s


def parse_levels(raw, on=None) -> list[dict]:
    """Accept a list of numbers or level objects, or text like '3100, 2900' — however you type it.

    Stored shape is always ``[{"price": 3100.0, "track": True, "side": "LONG"}, …]``; ``track``
    says whether the level counts towards the P&L, so you can keep a level on the chart without
    following it, and ``side`` says which way you expect it to go.

    A level with no ``added_at`` is stamped with ``on`` — the research date it belongs to —
    or with the current moment when that date is today. The stamp is what stops a level written
    down at noon from being "triggered" by the morning's move, and it is also what puts the
    level in the right place in the record.
    """
    if raw is None:
        return []
    if isinstance(raw, str):
        raw = [p for p in re.split(r"[\s,;|]+", raw) if p]
    levels = LV.normalise(raw)
    # IST, not UTC: the stamp is compared against the 09:15 market open, and the server may
    # well be running in UTC (Railway does)
    now = LV.now_ist()
    research = on if isinstance(on, date) else (date.fromisoformat(str(on)[:10]) if on else None)
    if research and research < now.date():
        stamp = f"{research.isoformat()}T00:00:00"      # research done earlier: it is dated then
    else:
        stamp = now.isoformat(timespec="seconds")
    for lv in levels:
        lv.setdefault("added_at", stamp)
    return levels


def merge_levels(existing, incoming, on=None) -> list[dict]:
    """Re-type the level list without losing what each level already knows.

    A level at a price that is already there keeps its bookings, its re-arm date and the day it
    was first written down. Everything you can actually edit — the direction, the target, the
    stop, whether it is tracked — comes from what you just submitted. Deleting a price still
    deletes its history, which is what removing a level means.
    """
    old = {round(l["price"], 4): l for l in LV.normalise(existing)}
    # which prices arrived with a direction of their own. A bare "3000, 2900" says nothing about
    # direction, so it must not silently flip a level you had pointed short — only an edit that
    # actually names a direction changes one.
    said_side: set = set()
    if isinstance(incoming, (list, tuple)):
        for it in incoming:
            if isinstance(it, dict) and it.get("side") and it.get("price") is not None:
                try:
                    said_side.add(round(float(it["price"]), 4))
                except (TypeError, ValueError):
                    pass

    out = []
    for lv in parse_levels(incoming, on):
        key = round(lv["price"], 4)
        prev = old.get(key)
        if prev:
            merged = {**lv}
            for keep in ("booked", "reset_on", "added_at"):
                if prev.get(keep) is not None:
                    merged[keep] = prev[keep]
            if key not in said_side and prev.get("side"):
                merged["side"] = prev["side"]
            out.append(merged)
        else:
            out.append(lv)
    return LV.normalise(out)


def to_dict(row: MyEquityStock) -> dict:
    return {
        "id": row.id, "symbol": row.symbol, "exchange": row.exchange, "company": row.company,
        "token": row.token, "added_on": row.added_on.isoformat() if row.added_on else None,
        "levels": LV.normalise(row.levels), "level_prices": LV.prices(row.levels),
        "category": clean_category(row.category), "sector": row.sector, "industry": row.industry,
        "sector_source": row.sector_source, "note": row.note or "",
        "touch_pct": float(row.touch_pct if row.touch_pct is not None else 0.25),
        "archived": bool(row.archived), "alerts_on": bool(getattr(row, "alerts_on", True)),
        "auto_fno": bool(getattr(row, "auto_fno", False)),
        # autofno fire history lives in alert_state as "autofno:<level>:<day>" keys.
        # Surfacing it lets the UI show a per-row "last fired" chip without a 2nd call.
        "alert_state": dict(getattr(row, "alert_state", {}) or {}),
        "last_touch_at": row.last_touch_at.strftime("%Y-%m-%d %H:%M") if row.last_touch_at else None,
        "last_touch_level": float(row.last_touch_level) if row.last_touch_level is not None else None,
    }


def list_stocks(db, user_id: int, include_archived: bool = False) -> list[MyEquityStock]:
    q = db.query(MyEquityStock).filter(MyEquityStock.user_id == user_id)
    if not include_archived:
        q = q.filter(MyEquityStock.archived.is_(False))
    return q.order_by(MyEquityStock.added_on.desc().nullslast(), MyEquityStock.symbol).all()


def get(db, user_id: int, stock_id: int) -> Optional[MyEquityStock]:
    return (db.query(MyEquityStock)
              .filter(MyEquityStock.user_id == user_id, MyEquityStock.id == stock_id).first())


def find(db, user_id: int, symbol: str, exchange: str) -> Optional[MyEquityStock]:
    return (db.query(MyEquityStock)
              .filter(MyEquityStock.user_id == user_id,
                      MyEquityStock.symbol == symbol.upper(),
                      MyEquityStock.exchange == exchange.upper()).first())


def add(db, user_id: int, *, symbol: str, exchange: str = "NSE", token: Optional[int] = None,
        company: Optional[str] = None, levels=None, note: str = "",
        added_on: Optional[date] = None, touch_pct: float = 0.25,
        category: str = "SWING", sector: Optional[str] = None,
        industry: Optional[str] = None) -> MyEquityStock:
    symbol = clean_symbol(symbol)
    exchange = (exchange or "NSE").upper()
    existing = find(db, user_id, symbol, exchange)
    if existing:
        # adding the same stock again means "update my research", not an error
        return update(db, user_id, existing.id, levels=levels, note=note or existing.note,
                      added_on=added_on, touch_pct=touch_pct, archived=False, category=category)
    if db.query(MyEquityStock).filter(MyEquityStock.user_id == user_id).count() >= MAX_STOCKS:
        raise ValueError(f"the workspace holds at most {MAX_STOCKS} stocks")
    row = MyEquityStock(
        user_id=user_id, symbol=symbol, exchange=exchange, token=token, company=company,
        added_on=added_on or date.today(),
        levels=parse_levels(levels, added_on or date.today()),
        note=(note or "").strip()[:2000],
        touch_pct=max(0.01, min(float(touch_pct or 0.25), 10.0)), archived=False,
        category=clean_category(category), sector=sector, industry=industry,
        sector_source="auto" if sector else None,
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    logger.info("my-equity: user %s added %s:%s", user_id, exchange, symbol)
    return row


def update(db, user_id: int, stock_id: int, **fields) -> MyEquityStock:
    row = get(db, user_id, stock_id)
    if row is None:
        raise ValueError("that stock is not in your workspace")
    if "levels" in fields and fields["levels"] is not None:
        on = fields.get("added_on") or row.added_on
        row.levels = merge_levels(row.levels, fields["levels"], on)
    if fields.get("note") is not None:
        row.note = str(fields["note"]).strip()[:2000]
    if fields.get("added_on"):
        v = fields["added_on"]
        row.added_on = v if isinstance(v, date) else date.fromisoformat(str(v)[:10])
    if fields.get("touch_pct") is not None:
        row.touch_pct = max(0.01, min(float(fields["touch_pct"]), 10.0))
    if fields.get("archived") is not None:
        row.archived = bool(fields["archived"])
    if fields.get("category") is not None:
        row.category = clean_category(fields["category"])
    if fields.get("alerts_on") is not None:
        row.alerts_on = bool(fields["alerts_on"])
    if fields.get("auto_fno") is not None:
        row.auto_fno = bool(fields["auto_fno"])
    if fields.get("sector") is not None:
        row.sector = str(fields["sector"]).strip()[:60] or None
        row.industry = (str(fields.get("industry") or "").strip()[:90] or None) or row.industry
        row.sector_source = fields.get("sector_source") or "manual"
    for key in ("token", "company"):
        if fields.get(key) is not None:
            setattr(row, key, fields[key])
    db.commit()
    db.refresh(row)
    return row


def remove(db, user_id: int, stock_id: int) -> bool:
    row = get(db, user_id, stock_id)
    if row is None:
        return False
    db.delete(row)
    db.commit()
    logger.info("my-equity: user %s removed %s", user_id, row.symbol)
    return True


def book_level(db, user_id: int, stock_id: int, level: float, *, kind: str = "",
               qty: float = 0, entry: float = 0, exit: float = 0,
               entered_on=None, exited_on=None, note: str = "", triggered_on=None) -> dict:
    """Close out a trade on one research level and re-arm it.

    The booking is appended to that level's history and ``reset_on`` is set to the exit date, so
    the level starts hunting for its next trigger from there. The level itself is untouched — the
    same price can be used again, or edited to a new one, without losing what it did.
    """
    row = get(db, user_id, stock_id)
    if row is None:
        raise ValueError("stock not found")
    level = float(level)
    levels = LV.normalise(row.levels)
    target = next((l for l in levels if abs(l["price"] - level) < 1e-6), None)
    if target is None:
        raise ValueError(f"{level:g} is not a research level on {row.symbol}")

    entry = float(entry or level)
    exit_px = float(exit or 0)
    if exit_px <= 0:
        raise ValueError("an exit price is needed to book a trade")
    qty = float(qty or 0)
    d_in = LV._as_date(entered_on) or LV._as_date(row.added_on) or date.today()
    d_out = LV._as_date(exited_on) or date.today()
    if d_out < d_in:
        raise ValueError("the exit date is before the entry date")

    pnl_per = exit_px - entry
    pnl = round(pnl_per * qty, 2) if qty else None
    kind = (kind or "").strip().upper()
    if kind not in ("PROFIT", "LOSS"):
        kind = "PROFIT" if pnl_per >= 0 else "LOSS"

    booking = {"kind": kind, "qty": qty or None, "entry": round(entry, 2),
               "exit": round(exit_px, 2), "entered_on": d_in.isoformat(),
               "exited_on": d_out.isoformat(), "days": (d_out - d_in).days,
               "pnl": pnl, "pnl_pct": round(pnl_per / entry * 100, 2) if entry else None,
               "note": (note or "").strip()[:200]}
    t_on = LV._as_date(triggered_on)
    if t_on:
        booking["triggered_on"] = t_on.isoformat()
    target["booked"] = [*(target.get("booked") or []), booking][-LV.MAX_BOOKED:]
    # re-arm from the exit date: the trade just closed must not be found again
    target["reset_on"] = d_out.isoformat()

    row.levels = LV.normalise(levels)
    flag_modified(row, "levels")
    row.updated_at = datetime.now(timezone.utc)
    db.commit()
    logger.info("my-equity: user %s booked %s on %s %s", user_id, kind, row.symbol, level)
    return {"stock": to_dict(row), "booking": booking}


def clear_booking(db, user_id: int, stock_id: int, level: float, index: int = -1) -> dict:
    """Undo a booking — remove it and, if it was the last one, re-arm from the research date."""
    row = get(db, user_id, stock_id)
    if row is None:
        raise ValueError("stock not found")
    levels = LV.normalise(row.levels)
    target = next((l for l in levels if abs(l["price"] - float(level)) < 1e-6), None)
    if target is None or not target.get("booked"):
        raise ValueError("nothing booked on that level")
    hist = list(target["booked"])
    try:
        hist.pop(index)
    except IndexError:
        raise ValueError("no booking at that position")
    if hist:
        target["booked"] = hist
        target["reset_on"] = hist[-1]["exited_on"]
    else:
        target.pop("booked", None)
        target.pop("reset_on", None)
    row.levels = LV.normalise(levels)
    flag_modified(row, "levels")
    db.commit()
    return {"stock": to_dict(row)}


def set_level_side(db, user_id: int, stock_id: int, level: float, side: str) -> dict:
    """Point one level long or short. Nothing else about it changes."""
    row = get(db, user_id, stock_id)
    if row is None:
        raise ValueError("stock not found")
    levels = LV.normalise(row.levels)
    target = next((l for l in levels if abs(l["price"] - float(level)) < 1e-6), None)
    if target is None:
        raise ValueError(f"{float(level):g} is not a research level on {row.symbol}")
    target["side"] = LV.clean_side(side)
    row.levels = LV.normalise(levels)
    flag_modified(row, "levels")
    row.updated_at = datetime.now(timezone.utc)
    db.commit()
    return {"stock": to_dict(row)}


def booking_stats(row: MyEquityStock) -> dict:
    """How this stock's research has actually worked out, across every level."""
    wins = losses = 0
    net = 0.0
    days: list[int] = []
    for lv in LV.normalise(row.levels):
        for b in lv.get("booked") or []:
            if b.get("kind") == "PROFIT":
                wins += 1
            else:
                losses += 1
            if b.get("pnl") is not None:
                net += float(b["pnl"])
            if b.get("days") is not None:
                days.append(int(b["days"]))
    total = wins + losses
    return {"booked": total, "wins": wins, "losses": losses,
            "net": round(net, 2) if total else None,
            "win_rate": round(wins / total * 100, 1) if total else None,
            "avg_days": round(sum(days) / len(days), 1) if days else None}


def timeline(row: MyEquityStock, watch: Optional[dict] = None) -> list[dict]:
    """Everything that has happened to this research, oldest first.

    One readable thread: the day the research was done, each level as it was written down, when
    price reached it, and every trade booked on it. This is the record the workspace is for —
    without it a level only ever shows its latest state and the history is invisible.
    """
    events: list[dict] = []
    if row.added_on:
        events.append({"on": row.added_on.isoformat(), "kind": "research",
                       "text": f"Researched {row.symbol}",
                       "detail": (row.note or "").strip() or None})

    by_level = {}
    for r in ((watch or {}).get("rows") or []):
        if r.get("level") is not None:
            by_level[round(float(r["level"]), 4)] = r

    for lv in LV.normalise(row.levels):
        price = lv["price"]
        side = lv.get("side", "LONG")
        stamp = lv.get("added_at")
        on = str(stamp)[:10] if stamp else (row.added_on.isoformat() if row.added_on else None)
        if on:
            events.append({"on": on, "at": str(stamp)[11:16] if stamp else None, "kind": "level",
                           "level": price, "side": side,
                           "text": f"Level {price:g} set ({'short' if side == 'SHORT' else 'long'})"})
        w = by_level.get(round(price, 4)) or {}
        if w.get("triggered_on"):
            events.append({"on": w["triggered_on"], "kind": "trigger", "level": price,
                           "text": f"Price reached {price:g}",
                           "detail": (f"{w['days_since']} day(s) ago" if w.get("days_since") else None)})
        for b in lv.get("booked") or []:
            if b.get("triggered_on"):
                events.append({"on": b["triggered_on"], "kind": "trigger", "level": price,
                               "text": f"Price reached {price:g}"})
            events.append({
                "on": b.get("exited_on"), "kind": "booked", "level": price,
                "text": ("Profit booked" if b.get("kind") == "PROFIT" else "Loss booked"),
                "pnl": b.get("pnl"), "pnl_pct": b.get("pnl_pct"), "days": b.get("days"),
                "qty": b.get("qty"), "entry": b.get("entry"), "exit": b.get("exit"),
                "detail": (b.get("note") or "").strip() or None,
                "bought_on": b.get("entered_on")})

    events.sort(key=lambda e: (str(e.get("on") or ""), str(e.get("at") or "")))
    return events


def mark_touch(db, row: MyEquityStock, level: float) -> None:
    """Remember that price reached one of the research levels (for the 'last touched' badge)."""
    try:
        row.last_touch_at = datetime.now(timezone.utc)
        row.last_touch_level = level
        db.commit()
    except Exception as exc:
        db.rollback()
        logger.debug("touch not saved for %s: %s", row.symbol, exc)
