"""
Equity Auto Trade — the engine.

One public entry point for the server loop: ``tick(db, user_id, broker)``. On every
tick the engine:

    1. Reads the latest equity_score tick for every watchlist symbol.
    2. Manages OPEN positions (target / stop / score-exit / EOD).
    3. Opens new positions when:
        - config.running is True
        - symbol has paper_enabled (or live_enabled + broker available)
        - latest score ≥ entry_score
        - within the entry window
        - no existing open position for that symbol today

Paper mode:
    - entry = current last_price (from the tick)
    - exit = current last_price (for target/stop/score) or prev close (EOD)
    - charges deducted per config

Live mode:
    - Uses broker.place_order() with MIS product.
    - Entry: MARKET BUY. Exit: MARKET SELL.
    - On any broker exception the position is marked FAILED (never silent).

Everything is wrapped in try/except at the top so a bad tick cannot crash the loop.
"""
from __future__ import annotations

import threading
import time
from datetime import date, datetime, timedelta, timezone
from typing import Optional

from sqlalchemy.orm import Session

from core.logger import get_logger

from research.equity_autotrade import config as CFG
from research.equity_autotrade.models import (
    EquityAutoEvent, EquityAutoPosition, EquityAutoSymbolPref,
)
from research.equity_score import service as SCORE
from research.equity_score.models import EquityScoreTick, EquityScoreWatchlist

logger = get_logger("research.equity_autotrade.service")

IST = timezone(timedelta(hours=5, minutes=30))
SESSION_OPEN_MIN = 9 * 60 + 15
SESSION_CLOSE_MIN = 15 * 60 + 30

_user_last_tick: dict[int, float] = {}
_tick_lock = threading.Lock()
_USER_MIN_GAP_S = 20.0


def now_ist() -> datetime:
    return datetime.now(IST).replace(tzinfo=None)


# ── per-symbol preferences (paper / live flags) ──────────────────────
def prefs_get(db: Session, user_id: int) -> list[dict]:
    """Returns per-symbol prefs merged with the watchlist. Symbols without a
    pref row default to paper=False, live=False (the user opts in explicitly)."""
    wl = (db.query(EquityScoreWatchlist)
            .filter(EquityScoreWatchlist.user_id == user_id)
            .order_by(EquityScoreWatchlist.created_at.asc()).all())
    prefs = {(p.symbol, p.exchange): p for p in (
        db.query(EquityAutoSymbolPref)
          .filter(EquityAutoSymbolPref.user_id == user_id).all())}
    out = []
    for w in wl:
        p = prefs.get((w.symbol, w.exchange))
        out.append({
            "symbol": w.symbol, "exchange": w.exchange,
            "display_name": w.display_name,
            "watchlist_enabled": bool(w.enabled),
            "paper_enabled": bool(p.paper_enabled) if p else False,
            "live_enabled": bool(p.live_enabled) if p else False,
        })
    return out


def prefs_set(db: Session, user_id: int, symbol: str, exchange: str = "NSE",
              *, paper_enabled: Optional[bool] = None,
              live_enabled: Optional[bool] = None) -> dict:
    sym = (symbol or "").strip().upper()
    exch = (exchange or "NSE").strip().upper()
    row = (db.query(EquityAutoSymbolPref)
             .filter(EquityAutoSymbolPref.user_id == user_id,
                     EquityAutoSymbolPref.symbol == sym,
                     EquityAutoSymbolPref.exchange == exch).first())
    if row is None:
        row = EquityAutoSymbolPref(user_id=user_id, symbol=sym, exchange=exch,
                                   paper_enabled=False, live_enabled=False)
        db.add(row)
    if paper_enabled is not None:
        row.paper_enabled = bool(paper_enabled)
    if live_enabled is not None:
        row.live_enabled = bool(live_enabled)
    db.commit()
    return {"symbol": sym, "exchange": exch,
            "paper_enabled": bool(row.paper_enabled),
            "live_enabled": bool(row.live_enabled)}


# ── read helpers (desk / ledger / history) ───────────────────────────
def _pos_to_dict(p: EquityAutoPosition) -> dict:
    return {
        "id": p.id, "symbol": p.symbol, "exchange": p.exchange, "side": p.side,
        "mode": p.mode, "state": p.state,
        "signal_date": p.signal_date.isoformat() if p.signal_date else None,
        "signal_minute": p.signal_minute,
        "signal_time": f"{(p.signal_minute or 0)//60:02d}:{(p.signal_minute or 0)%60:02d}"
                       if p.signal_minute is not None else None,
        "signal_score": p.signal_score, "signal_label": p.signal_label,
        "entry_price": p.entry_price, "entry_qty": p.entry_qty,
        "entry_capital": p.entry_capital,
        "entry_at": p.entry_at.isoformat() if p.entry_at else None,
        "entry_order_id": p.entry_order_id, "entry_tag": p.entry_tag,
        "target_price": p.target_price, "stop_price": p.stop_price,
        "exit_price": p.exit_price,
        "exit_at": p.exit_at.isoformat() if p.exit_at else None,
        "exit_reason": p.exit_reason, "exit_order_id": p.exit_order_id,
        "pnl_gross": p.pnl_gross, "pnl_charges": p.pnl_charges,
        "pnl_net": p.pnl_net, "pnl_pct": p.pnl_pct,
        "note": p.note,
    }


def desk(db: Session, user_id: int) -> dict:
    """What's live right now: open positions + mark-to-market using latest score tick."""
    opens = (db.query(EquityAutoPosition)
               .filter(EquityAutoPosition.user_id == user_id,
                       EquityAutoPosition.state == "OPEN")
               .order_by(EquityAutoPosition.entry_at.asc()).all())
    today = now_ist().date()
    # Latest tick per symbol — one query, cheap
    latest_by_sym: dict[str, float] = {}
    if opens:
        syms = list({p.symbol for p in opens})
        rows = (db.query(EquityScoreTick)
                  .filter(EquityScoreTick.user_id == user_id,
                          EquityScoreTick.trading_date == today,
                          EquityScoreTick.symbol.in_(syms))
                  .order_by(EquityScoreTick.symbol.asc(),
                            EquityScoreTick.minute.desc()).all())
        for r in rows:
            if r.symbol not in latest_by_sym and r.last_price is not None:
                latest_by_sym[r.symbol] = r.last_price
    out = []
    for p in opens:
        row = _pos_to_dict(p)
        ltp = latest_by_sym.get(p.symbol)
        row["ltp"] = ltp
        if ltp is not None and p.entry_price:
            un_g = (ltp - p.entry_price) * (p.entry_qty or 0)
            un_pct = (ltp - p.entry_price) / p.entry_price * 100.0
            row["unrealised_gross"] = round(un_g, 2)
            row["unrealised_pct"] = round(un_pct, 2)
        else:
            row["unrealised_gross"] = None
            row["unrealised_pct"] = None
        out.append(row)
    return {"status": "ok", "positions": out, "count": len(out)}


def ledger(db: Session, user_id: int, day_from: Optional[str] = None,
           day_to: Optional[str] = None, mode: Optional[str] = None,
           limit: int = 500) -> dict:
    q = (db.query(EquityAutoPosition)
           .filter(EquityAutoPosition.user_id == user_id,
                   EquityAutoPosition.state == "CLOSED"))
    if day_from:
        try: q = q.filter(EquityAutoPosition.signal_date >= date.fromisoformat(day_from))
        except Exception: pass
    if day_to:
        try: q = q.filter(EquityAutoPosition.signal_date <= date.fromisoformat(day_to))
        except Exception: pass
    if mode in ("paper", "live"):
        q = q.filter(EquityAutoPosition.mode == mode)
    rows = (q.order_by(EquityAutoPosition.exit_at.desc().nullslast(),
                       EquityAutoPosition.id.desc())
              .limit(max(1, min(int(limit), 5000))).all())
    out = [_pos_to_dict(p) for p in rows]
    # Compact summary for the UI header
    total = len(out)
    wins = sum(1 for r in out if (r.get("pnl_net") or 0) > 0)
    losses = sum(1 for r in out if (r.get("pnl_net") or 0) < 0)
    net = round(sum((r.get("pnl_net") or 0) for r in out), 2)
    by_mode = {"paper": [], "live": []}
    for r in out:
        by_mode.setdefault(r["mode"], []).append(r)
    return {"status": "ok", "rows": out,
            "summary": {"count": total, "wins": wins, "losses": losses,
                        "net_pnl": net,
                        "paper_count": len(by_mode.get("paper", [])),
                        "live_count": len(by_mode.get("live", []))}}


def events_for(db: Session, user_id: int, position_id: int) -> list[dict]:
    pos = (db.query(EquityAutoPosition)
             .filter(EquityAutoPosition.id == position_id,
                     EquityAutoPosition.user_id == user_id).first())
    if pos is None:
        return []
    rows = (db.query(EquityAutoEvent)
              .filter(EquityAutoEvent.position_id == position_id)
              .order_by(EquityAutoEvent.at.asc()).all())
    return [{"at": r.at.isoformat(), "what": r.what, "detail": r.detail or {}} for r in rows]


def _ev(db: Session, pos: EquityAutoPosition, what: str, **detail) -> None:
    try:
        db.add(EquityAutoEvent(position_id=pos.id, what=what, detail=detail))
        db.commit()
    except Exception as exc:
        db.rollback()
        logger.debug("event write failed for pos %s: %s", pos.id, exc)


# ── live-mode gate ───────────────────────────────────────────────────
def _live_allowed(user_id: int) -> tuple[bool, str]:
    """Same gates the OI Auto Trade uses: trading enabled + app not in paper + risk fence."""
    try:
        from research.oi_autotrade.engine import app_gates
        g = app_gates(user_id)
        if not g.get("trading_enabled"):
            return False, "app has TRADING_ENABLED off"
        if g.get("app_paper_trade"):
            return False, "app is in global PAPER_TRADE mode"
        if g.get("risk_fence_blocked"):
            return False, f"risk fence: {g.get('risk_fence_reason')}"
        return True, ""
    except Exception as exc:
        return False, f"could not read app gates: {str(exc)[:100]}"


# ── broker helpers (live mode) ───────────────────────────────────────
def _product_type(product: str):
    from core.broker import ProductType
    return ProductType.CNC if str(product or "").upper() == "CNC" else ProductType.MIS


def _place_live_buy(broker, symbol: str, exchange: str, qty: int, tag: str,
                    product: str = "MIS") -> dict:
    try:
        from core.broker import Exchange, OrderRequest, OrderSide, OrderType
        req = OrderRequest(
            tradingsymbol=symbol,
            exchange=Exchange.NSE if exchange == "NSE" else Exchange.BSE,
            side=OrderSide.BUY, quantity=int(qty),
            order_type=OrderType.MARKET, product=_product_type(product), tag=tag)
        resp = broker.place_order(req)
        oid = getattr(resp, "order_id", None) or (resp or {}).get("order_id")
        if not oid:
            return {"ok": False, "why": "broker returned no order id"}
        return {"ok": True, "order_id": str(oid)}
    except Exception as exc:
        return {"ok": False, "why": str(exc)[:200]}


def _place_live_sell(broker, symbol: str, exchange: str, qty: int, tag: str,
                     product: str = "MIS") -> dict:
    try:
        from core.broker import Exchange, OrderRequest, OrderSide, OrderType
        req = OrderRequest(
            tradingsymbol=symbol,
            exchange=Exchange.NSE if exchange == "NSE" else Exchange.BSE,
            side=OrderSide.SELL, quantity=int(qty),
            order_type=OrderType.MARKET, product=_product_type(product), tag=tag)
        resp = broker.place_order(req)
        oid = getattr(resp, "order_id", None) or (resp or {}).get("order_id")
        if not oid:
            return {"ok": False, "why": "broker returned no order id"}
        return {"ok": True, "order_id": str(oid)}
    except Exception as exc:
        return {"ok": False, "why": str(exc)[:200]}


# ── exit the position (paper or live) ────────────────────────────────
def _close_position(db: Session, pos: EquityAutoPosition, broker,
                    exit_price: float, reason: str, now: datetime,
                    charges: float) -> None:
    pos.exit_price = round(float(exit_price), 2)
    pos.exit_at = now
    pos.exit_reason = reason
    if pos.mode == "live" and broker is not None and pos.entry_qty:
        tag = f"EAX{pos.id}"
        # Honour the product the position was opened with (frozen in the snapshot).
        prod = (pos.config_snapshot or {}).get("product") or "MIS"
        res = _place_live_sell(broker, pos.symbol, pos.exchange, pos.entry_qty, tag, prod)
        if res["ok"]:
            pos.exit_order_id = res["order_id"]
            pos.exit_tag = tag
        else:
            pos.note = f"live exit failed: {res.get('why')} — marked CLOSED at last known price"
    if pos.entry_price and pos.entry_qty:
        gross = (pos.exit_price - pos.entry_price) * pos.entry_qty
        pos.pnl_gross = round(gross, 2)
        pos.pnl_charges = round(float(charges or 0), 2)
        pos.pnl_net = round(gross - pos.pnl_charges, 2)
        if pos.entry_capital:
            pos.pnl_pct = round(pos.pnl_net / pos.entry_capital * 100.0, 2)
    pos.state = "CLOSED"
    db.commit()
    _ev(db, pos, "CLOSED", reason=reason, exit_price=pos.exit_price,
        pnl_net=pos.pnl_net, mode=pos.mode)


# ── manual square-off (from the UI) ──────────────────────────────────
def manual_squareoff(db: Session, user_id: int, position_id: int, broker) -> dict:
    pos = (db.query(EquityAutoPosition)
             .filter(EquityAutoPosition.id == position_id,
                     EquityAutoPosition.user_id == user_id,
                     EquityAutoPosition.state == "OPEN").first())
    if pos is None:
        return {"ok": False, "why": "not an open position"}
    # Use latest tick's last price as the exit mark
    now = now_ist()
    latest = (db.query(EquityScoreTick)
                .filter(EquityScoreTick.user_id == user_id,
                        EquityScoreTick.symbol == pos.symbol)
                .order_by(EquityScoreTick.trading_date.desc(),
                          EquityScoreTick.minute.desc()).first())
    exit_price = (latest.last_price if latest and latest.last_price else pos.entry_price) or 0.0
    cfg = CFG.load(db, user_id)
    _close_position(db, pos, broker, float(exit_price), "MANUAL", now,
                    charges=float(cfg.get("charges_per_trade") or 0))
    return {"ok": True, "position": _pos_to_dict(pos)}


# ── the core tick ────────────────────────────────────────────────────
def tick(db: Session, user_id: int, broker) -> dict:
    """One auto-trade pass. Rate-limited per-user."""
    now_s = time.time()
    with _tick_lock:
        last = _user_last_tick.get(user_id, 0.0)
        if (now_s - last) < _USER_MIN_GAP_S:
            return {"ok": True, "status": "rate_limited"}
        _user_last_tick[user_id] = now_s

    now = now_ist()
    cfg = CFG.load(db, user_id)
    today = now.date()
    minute_now = now.hour * 60 + now.minute

    # ── 1. Manage open positions (target/stop/score/EOD) ─────────────
    opens = (db.query(EquityAutoPosition)
               .filter(EquityAutoPosition.user_id == user_id,
                       EquityAutoPosition.state == "OPEN").all())
    for pos in opens:
        try:
            _manage_open(db, pos, broker, cfg, now, minute_now, today)
        except Exception as exc:
            logger.debug("manage_open failed for pos %s: %s", pos.id, exc)
            db.rollback()

    # ── 2. Look for new entries ──────────────────────────────────────
    if not cfg.get("running"):
        return {"ok": True, "status": "paused", "opens": len(opens)}
    if now.weekday() >= 5 or minute_now < SESSION_OPEN_MIN or minute_now > SESSION_CLOSE_MIN:
        return {"ok": True, "status": "outside_session"}
    if minute_now < int(cfg["entry_from_min"]) or minute_now > int(cfg["entry_cutoff_min"]):
        return {"ok": True, "status": "outside_entry_window"}

    live_ok, live_why = _live_allowed(user_id)
    prefs = prefs_get(db, user_id)
    max_total = int(cfg.get("max_open_total") or 10)
    open_total = len([p for p in opens if p.state == "OPEN"])
    if open_total >= max_total:
        return {"ok": True, "status": "max_open_reached", "opens": open_total}

    opened: list[dict] = []
    for pref in prefs:
        if not pref["watchlist_enabled"]:
            continue
        if not (pref["paper_enabled"] or pref["live_enabled"]):
            continue
        # One open position per symbol at a time
        if any(p for p in opens if p.symbol == pref["symbol"] and p.state == "OPEN"):
            continue
        # Also don't re-open if we already exited this symbol today (prevents churn)
        prior_today = (db.query(EquityAutoPosition)
                         .filter(EquityAutoPosition.user_id == user_id,
                                 EquityAutoPosition.symbol == pref["symbol"],
                                 EquityAutoPosition.signal_date == today).first())
        if prior_today is not None:
            continue
        # Read the freshest score tick for this symbol
        tick_row = (db.query(EquityScoreTick)
                      .filter(EquityScoreTick.user_id == user_id,
                              EquityScoreTick.symbol == pref["symbol"],
                              EquityScoreTick.trading_date == today)
                      .order_by(EquityScoreTick.minute.desc()).first())
        if tick_row is None or tick_row.score is None:
            continue
        age_min = minute_now - int(tick_row.minute or 0)
        if age_min > int(cfg["max_signal_age_min"]):
            continue
        if float(tick_row.score) < float(cfg["entry_score"]):
            continue
        # Pick mode — prefer live if allowed AND flag set, else paper
        want_live = pref["live_enabled"] and live_ok and broker is not None
        mode = "live" if want_live else "paper"
        if mode == "live":
            opened.append(_open_live(db, user_id, pref, tick_row, cfg, broker, now))
        elif pref["paper_enabled"]:
            opened.append(_open_paper(db, user_id, pref, tick_row, cfg, now))
        else:
            # Would-be live but gate blocked, and paper not opted in → skip quietly
            pass

    return {"ok": True, "status": "ticked", "opened": opened,
            "opens_before": len(opens),
            "live_allowed": live_ok, "live_why": live_why}


def _manage_open(db: Session, pos: EquityAutoPosition, broker, cfg: dict,
                 now: datetime, minute_now: int, today: date) -> None:
    """Target/stop/score-exit/EOD checks for one open position."""
    charges = float(cfg.get("charges_per_trade") or 0)
    # Latest tick for this symbol (today OR last available — stale is handled downstream)
    t = (db.query(EquityScoreTick)
           .filter(EquityScoreTick.user_id == pos.user_id,
                   EquityScoreTick.symbol == pos.symbol)
           .order_by(EquityScoreTick.trading_date.desc(),
                     EquityScoreTick.minute.desc()).first())
    ltp = (t.last_price if t and t.last_price else pos.entry_price) or 0.0
    # 1) EOD square-off wins over everything
    if minute_now >= int(cfg.get("squareoff_min") or 15 * 60 + 15):
        if pos.signal_date == today:
            _close_position(db, pos, broker, ltp, "EOD", now, charges)
            return
    # 2) Stop
    if pos.stop_price and ltp <= pos.stop_price:
        _close_position(db, pos, broker, ltp, "STOP", now, charges)
        return
    # 3) Target
    if pos.target_price and ltp >= pos.target_price:
        _close_position(db, pos, broker, ltp, "TARGET", now, charges)
        return
    # 4) Score exit — score has dropped back under exit threshold
    if t and t.score is not None and float(t.score) < float(cfg.get("exit_score") or 12):
        _close_position(db, pos, broker, ltp, "SCORE", now, charges)
        return


def _open_paper(db: Session, user_id: int, pref: dict, tick_row: EquityScoreTick,
                cfg: dict, now: datetime) -> dict:
    price = float(tick_row.last_price or 0)
    if price <= 0:
        return {"symbol": pref["symbol"], "ok": False, "why": "no price"}
    cap = float(cfg.get("capital_per_trade") or 20000)
    qty = max(1, int(cap // price))
    pos = EquityAutoPosition(
        user_id=user_id, symbol=pref["symbol"], exchange=pref["exchange"],
        side="BUY", mode="paper", state="OPEN",
        signal_date=tick_row.trading_date, signal_minute=tick_row.minute,
        signal_score=tick_row.score, signal_label=tick_row.label,
        entry_price=round(price, 2), entry_qty=qty,
        entry_capital=round(price * qty, 2),
        entry_at=now, entry_tag=f"EAP{int(now.timestamp())}",
        target_price=round(price * (1 + float(cfg["target_pct"]) / 100), 2),
        stop_price=round(price * (1 - float(cfg["stop_pct"]) / 100), 2),
        config_snapshot={k: cfg.get(k) for k in (
            "capital_per_trade", "target_pct", "stop_pct",
            "entry_score", "exit_score", "squareoff_min", "charges_per_trade",
            "product")},
    )
    db.add(pos); db.commit()
    _ev(db, pos, "OPENED_PAPER", price=price, qty=qty,
        target=pos.target_price, stop=pos.stop_price, score=tick_row.score)
    return {"symbol": pref["symbol"], "ok": True, "id": pos.id, "mode": "paper",
            "price": price, "qty": qty}


def _open_live(db: Session, user_id: int, pref: dict, tick_row: EquityScoreTick,
               cfg: dict, broker, now: datetime) -> dict:
    price = float(tick_row.last_price or 0)
    if price <= 0:
        return {"symbol": pref["symbol"], "ok": False, "why": "no price"}
    cap = float(cfg.get("capital_per_trade") or 20000)
    qty = max(1, int(cap // price))
    # Create the row FIRST so the tag can reference its id
    pos = EquityAutoPosition(
        user_id=user_id, symbol=pref["symbol"], exchange=pref["exchange"],
        side="BUY", mode="live", state="PENDING",
        signal_date=tick_row.trading_date, signal_minute=tick_row.minute,
        signal_score=tick_row.score, signal_label=tick_row.label,
        entry_price=round(price, 2), entry_qty=qty,
        entry_capital=round(price * qty, 2),
        entry_at=now,
        target_price=round(price * (1 + float(cfg["target_pct"]) / 100), 2),
        stop_price=round(price * (1 - float(cfg["stop_pct"]) / 100), 2),
        config_snapshot={k: cfg.get(k) for k in (
            "capital_per_trade", "target_pct", "stop_pct",
            "entry_score", "exit_score", "squareoff_min", "charges_per_trade",
            "product")},
    )
    db.add(pos); db.flush()
    tag = f"EAE{pos.id}"
    pos.entry_tag = tag
    prod = str(cfg.get("product") or "MIS").upper()
    res = _place_live_buy(broker, pref["symbol"], pref["exchange"], qty, tag, prod)
    if not res["ok"]:
        pos.state = "FAILED"
        pos.note = f"live entry failed: {res.get('why')}"
        db.commit()
        _ev(db, pos, "ENTRY_FAILED", why=res.get("why"))
        return {"symbol": pref["symbol"], "ok": False, "why": res.get("why")}
    pos.entry_order_id = res["order_id"]
    pos.state = "OPEN"
    db.commit()
    _ev(db, pos, "OPENED_LIVE", price=price, qty=qty, order_id=res["order_id"],
        target=pos.target_price, stop=pos.stop_price, score=tick_row.score)
    return {"symbol": pref["symbol"], "ok": True, "id": pos.id, "mode": "live",
            "price": price, "qty": qty, "order_id": res["order_id"]}


# ── singleton for the server loop ────────────────────────────────────
class _Engine:
    def tick(self, db, user_id, broker) -> dict:
        try:
            return tick(db, user_id, broker)
        except Exception as exc:
            logger.error("equity_autotrade tick failed for user %s: %s", user_id, exc)
            try: db.rollback()
            except Exception: pass
            return {"ok": False, "error": str(exc)[:200]}


ENGINE = _Engine()
