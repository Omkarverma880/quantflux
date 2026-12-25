"""
OI bias auto-trader — the paper/live desk.

THE RULE
    From 10:00, read the OI Lab's "who is in control" score for each enabled index (NIFTY,
    SENSEX, BANKNIFTY) from the bias tape — each index on its OWN score and its own settings.
    Score >= the index's call threshold buys its call; <= its put threshold buys its put. One
    call and one put per index per day, at most. A GTT sells at the target (a multiple of the
    fill, the fill plus points, or the fill plus a percentage). With the stop switched on, the
    GTT is an OCO: stop and target, and whichever fires cancels the other. Anything still open
    on its expiry day is squared off at the square-off time.

THE SAFETY RULES, which matter more than the trading rule
    Intent before order   The position row is committed as PENDING_ENTRY, with its Kite tag,
                          BEFORE the order is sent. A crash in between is recovered by finding
                          the order by its tag — it is never placed twice.
    Fill before target    The GTT is placed only after the broker confirms the fill, at the
                          real average price, never the LTP at signal time.
    Hold before sell      Every exit is capped at the quantity Zerodha says is actually held.
                          A GTT that fired a moment ago, or a manual exit in Kite, can never
                          turn our square-off into a short.
    One gate, one place   A live order needs this desk in live mode AND the app out of paper
                          mode AND the risk fence down. ``_live_allowed`` is the only check;
                          a refusal is reported, never quietly downgraded to paper.
    Manage regardless     Open positions are managed whether or not auto-entry is switched on.
                          Expiry square-off cannot depend on a toggle.

Positions are held across days, so every piece of state is in ``oi_auto_position``. This
module keeps nothing in memory that a restart could lose.
"""
from __future__ import annotations

import math
import threading
import time as _time
from datetime import date, datetime, timedelta
from typing import Optional

from core.logger import get_logger
from research.oi_autotrade import config as CFG
from research.oi_autotrade import contracts as CT
from research.oi_lab import indices as IX

logger = get_logger("research.oi_autotrade.engine")

TICK = 0.05
ACTIVE = ("PENDING_ENTRY", "OPEN", "EXIT_PENDING")
FAST_EVERY_S = 5.0          # something in flight
SLOW_EVERY_S = 15.0         # nothing waiting on the broker
PAPER_CANDLE_EVERY_S = 60   # how often a paper position re-reads its candles
LOST_ORDER_GRACE = timedelta(minutes=3)

_last_tick: dict[int, float] = {}
_user_locks: dict[int, threading.Lock] = {}
_locks_guard = threading.Lock()
_status: dict[int, dict] = {}
_paper_candle_at: dict[int, float] = {}
_paper_scanned_to: dict[int, datetime] = {}     # last candle a paper position has been checked to
_gtt_retry_at: dict[int, float] = {}
GTT_RETRY_EVERY_S = 60
# GTT legs are LIMIT orders. The stop leg sells this far under its trigger so that a fast fall
# still fills instead of resting above the market.
STOP_LIMIT_BUFFER = 0.05
GTT_PLACE_FAILED = "the target GTT could not be placed"


def _lock_for(user_id: int) -> threading.Lock:
    with _locks_guard:
        return _user_locks.setdefault(user_id, threading.Lock())


def ceil_tick(x: float) -> float:
    return round(math.ceil(round(float(x) / TICK, 6)) * TICK, 2)


def round_tick(x: float) -> float:
    return round(round(float(x) / TICK) * TICK, 2)


def hhmm(m: int) -> str:
    return f"{int(m) // 60:02d}:{int(m) % 60:02d}"


def _ev(pos, what: str, **detail) -> None:
    """Append to the audit trail. The list is replaced, not mutated, so the ORM sees it."""
    e = {"at": IX.now_ist().strftime("%Y-%m-%d %H:%M:%S"), "what": what}
    e.update({k: v for k, v in detail.items() if v is not None})
    pos.events = [*(pos.events or []), e]


def _attention(pos, why: str) -> None:
    pos.needs_attention = True
    pos.attention = why[:500]
    _ev(pos, "ATTENTION", why=why[:300])
    logger.warning("oi autotrade #%s needs attention: %s", pos.id, why)


# ── gates ───────────────────────────────────────────────────────────────────
def app_gates(user_id: int) -> dict:
    from config import settings
    fence_blocked, fence_reason = False, None
    try:
        from core.risk_fence import is_trading_blocked
        fence_blocked, fence_reason = is_trading_blocked(user_id)
    except Exception as exc:
        logger.debug("risk fence read failed: %s", exc)
    return {
        "trading_enabled": bool(getattr(settings, "TRADING_ENABLED", False)),
        "app_paper_trade": bool(getattr(settings, "PAPER_TRADE", True)),
        "risk_fence_blocked": bool(fence_blocked),
        "risk_fence_reason": fence_reason,
    }


def _live_allowed(user_id: int) -> tuple[bool, str]:
    g = app_gates(user_id)
    if not g["trading_enabled"]:
        return False, "the app has TRADING_ENABLED off"
    if g["app_paper_trade"]:
        return False, "the app itself is in paper mode (PAPER_TRADE)"
    if g["risk_fence_blocked"]:
        return False, f"risk fence: {g['risk_fence_reason']}"
    return True, ""


# ── broker views, read once per tick ────────────────────────────────────────
class Snapshot:
    """Orders, GTTs and net positions, each read at most once per tick and only if needed."""

    def __init__(self, broker):
        self.broker = broker
        self._orders = None
        self._gtts = None
        self._net = None

    def orders(self) -> Optional[list[dict]]:
        if self._orders is None:
            try:
                self._orders = self.broker.get_orders() or []
            except Exception as exc:
                logger.debug("get_orders failed: %s", exc)
                return None
        return self._orders

    def order(self, order_id: Optional[str] = None, tag: Optional[str] = None) -> Optional[dict]:
        for o in self.orders() or []:
            if order_id and str(o.get("order_id")) == str(order_id):
                return o
            if tag and not order_id and o.get("tag") == tag:
                return o
        return None

    def gtts(self) -> Optional[dict]:
        if self._gtts is None:
            try:
                self._gtts = {str(g.get("id")): g for g in (self.broker.get_gtts() or [])
                              if isinstance(g, dict) and g.get("id") is not None}
            except Exception as exc:
                logger.debug("get_gtts failed: %s", exc)
                return None
        return self._gtts

    def net_qty(self, symbol: str) -> Optional[int]:
        if self._net is None:
            try:
                self._net = {}
                for p in self.broker.get_positions("net") or []:
                    sym = getattr(p, "tradingsymbol", None) or (p or {}).get("tradingsymbol")
                    q = getattr(p, "quantity", None)
                    if q is None and isinstance(p, dict):
                        q = p.get("quantity")
                    self._net[sym] = self._net.get(sym, 0) + int(q or 0)
            except Exception as exc:
                logger.debug("get_positions failed: %s", exc)
                self._net = None
                return None
        return self._net.get(symbol, 0)


def _quote(broker, rows: list[tuple[str, str]]) -> dict:
    """{symbol: {ltp, bid, ask, high}} for (exchange, symbol) pairs, in one call."""
    keys = list({f"{e}:{s}" for e, s in rows})
    if not keys:
        return {}
    try:
        q = broker.get_quote(keys) or {}
    except Exception as exc:
        logger.debug("quote failed: %s", exc)
        return {}
    out = {}
    for k, v in q.items():
        v = v or {}
        depth = v.get("depth") or {}
        bid = next((float(x["price"]) for x in depth.get("buy") or []
                    if float(x.get("price") or 0) > 0), None)
        ask = next((float(x["price"]) for x in depth.get("sell") or []
                    if float(x.get("price") or 0) > 0), None)
        ltp = float(v.get("last_price") or 0) or None
        out[k.split(":", 1)[-1]] = {"ltp": ltp, "bid": bid, "ask": ask,
                                    "high": float((v.get("ohlc") or {}).get("high") or 0) or None}
    return out


def _place_oco(broker, pos, ltp: float) -> str:
    """Stop + target as ONE two-leg GTT, so Zerodha cancels the other leg the instant one
    fires and the position can never be sold twice.

    The broker's own ``place_oco_gtt`` sends a MARKET stop leg and a CNC product, which suit
    the equity strategy it was written for, not a carried option; it is left untouched and the
    two-leg GTT is placed here instead, with both legs LIMIT and NRML."""
    from config import settings
    if settings.PAPER_TRADE:                     # mirrors Broker.place_gtt in app paper mode
        return f"PAPER-OCO-{pos.id}"
    stop, target = float(pos.stop_price), float(pos.target_price)
    stop_limit = max(TICK, CFG._floor_tick(stop * (1 - STOP_LIMIT_BUFFER)))
    leg = {"transaction_type": "SELL", "quantity": int(pos.qty), "order_type": "LIMIT",
           "product": "NRML"}
    kite = broker.kite
    res = kite.place_gtt(trigger_type=kite.GTT_TYPE_OCO, tradingsymbol=pos.tradingsymbol,
                         exchange=pos.exchange, trigger_values=[stop, target],
                         last_price=float(ltp),
                         orders=[{**leg, "price": stop_limit}, {**leg, "price": target}])
    return str(res.get("trigger_id") if isinstance(res, dict) else res)


# ── the score ───────────────────────────────────────────────────────────────
def latest_score(db, index: str, now: datetime, max_age_min: int) -> dict:
    """The newest bias-tape reading for today, and whether it is fresh enough to act on."""
    from core.models import OIBiasTick
    row = (db.query(OIBiasTick)
             .filter(OIBiasTick.index_key == index, OIBiasTick.trading_date == now.date())
             .order_by(OIBiasTick.minute.desc()).first())
    if row is None or row.score is None:
        return {"ok": False, "why": "no bias-tape reading yet today"}
    now_min = now.hour * 60 + now.minute
    age = now_min - int(row.minute)
    out = {"score": float(row.score), "label": row.label, "minute": int(row.minute),
           "time": hhmm(int(row.minute)), "spot": row.spot, "age_min": age}
    if age > max_age_min:
        return {**out, "ok": False,
                "why": f"the newest reading is {age} min old — the tape may have stopped"}
    return {**out, "ok": True}


def confirmed(db, index: str, day, side: str, threshold: float, candles: int) -> dict:
    """Scalper-style confirmation: do the last ``candles`` minute readings all meet
    the directional threshold?  Returns {ok, scores:[...], why}.

    ``side`` is 'CE' (requires each score >= threshold) or 'PE' (<=). Only the
    most recent ``candles`` rows for today are considered. If fewer rows exist
    the check fails and the engine waits. This never modifies anything.
    """
    from core.models import OIBiasTick
    rows = (db.query(OIBiasTick)
              .filter(OIBiasTick.index_key == index,
                      OIBiasTick.trading_date == day,
                      OIBiasTick.score.isnot(None))
              .order_by(OIBiasTick.minute.desc()).limit(int(candles)).all())
    if len(rows) < int(candles):
        return {"ok": False, "scores": [float(r.score) for r in rows],
                "why": f"waiting for {int(candles)} tape rows ({len(rows)} so far)"}
    scores = [float(r.score) for r in rows]
    if side == "CE":
        ok = all(s >= threshold for s in scores)
    else:
        ok = all(s <= threshold for s in scores)
    return {"ok": ok, "scores": scores,
            "why": None if ok else f"only {sum(1 for s in scores if (s >= threshold if side == 'CE' else s <= threshold))}/{len(scores)} candles meet the threshold"}


# ── the desk ────────────────────────────────────────────────────────────────
class Engine:
    def check(self, db, user_id: int, broker) -> dict:
        now = IX.now_ist()
        cfg = CFG.load(db, user_id)
        lock = _lock_for(user_id)
        if not lock.acquire(blocking=False):
            return {"skipped": "busy"}
        try:
            from core.models import OIAutoPosition
            active = (db.query(OIAutoPosition)
                        .filter(OIAutoPosition.user_id == user_id,
                                OIAutoPosition.state.in_(ACTIVE)).all())
            busy = any(p.mode == "live" and p.state != "OPEN" for p in active)
            every = FAST_EVERY_S if busy else SLOW_EVERY_S
            if _time.time() - _last_tick.get(user_id, 0) < every:
                return {"skipped": "too soon"}
            _last_tick[user_id] = _time.time()

            snap = Snapshot(broker)
            managed = self._manage(db, user_id, broker, cfg, now, active, snap)
            # Record extra bias tapes (BANKNIFTY and anything else beyond the
            # default NIFTY/SENSEX pair) INDEPENDENTLY of cfg["running"]. The
            # tape is a read-only data pipeline — pausing auto-entries should
            # not stop a separate strategy (Scalper, Gap+Score+ORB) from seeing
            # its score. Still gated to weekdays because the underlying quote
            # call would fail on a weekend regardless.
            if now.weekday() < 5:
                # the tape rolls the session back on a failed write — so nothing of ours may
                # be pending when it runs
                db.commit()
                self._record_extra_tapes(db, broker, cfg)
            entries = (self._entries(db, user_id, broker, cfg, now, snap)
                       if cfg["running"] else {"state": "auto-entry is switched off"})
            _status[user_id] = {"at": now.strftime("%H:%M:%S"), "managed": managed,
                                "entries": entries}
            return _status[user_id]
        except Exception as exc:
            logger.exception("oi autotrade tick failed for user %s", user_id)
            try:
                db.rollback()
            except Exception:
                pass
            _status[user_id] = {"at": now.strftime("%H:%M:%S"), "error": str(exc)[:300]}
            return _status[user_id]
        finally:
            lock.release()

    @staticmethod
    def _record_extra_tapes(db, broker, cfg: dict) -> None:
        """The bias tape records NIFTY and SENSEX on its own. Any other enabled index (today:
        BANKNIFTY) needs its score recorded too, or it would never have one to trade on. This
        calls the tape's existing ``record`` for that index only — the tape module and the OI
        Lab are not changed, and ``record`` already limits itself to one write per minute."""
        try:
            from research.oi_lab import bias_tape as TAPE
            extra = [k for k in CFG.INDICES
                     if k not in TAPE.DEFAULT_INDICES and CFG.index_cfg(cfg, k).get("enabled")]
            if not extra:
                return
            from research.oi_lab.live import SERVICE
            TAPE.record(db, broker, SERVICE, indices=extra)
        except Exception as exc:
            logger.debug("extra bias tape recording failed: %s", exc)

    # ── entries ──
    def _entries(self, db, user_id: int, broker, cfg: dict, now: datetime, snap) -> dict:
        from core.models import OIAutoPosition
        now_min = now.hour * 60 + now.minute
        out: dict = {}
        if now.weekday() >= 5:
            return {"state": "weekend"}
        if now_min < cfg["entry_from"]:
            return {"state": f"entries open at {hhmm(cfg['entry_from'])}"}
        if now_min > cfg["entry_until"]:
            return {"state": f"entries closed at {hhmm(cfg['entry_until'])}"}

        # The app-wide gates are the same for every index; read them once, and only if some
        # index is actually set to live.
        modes = CFG.modes(cfg)
        live_ok, live_why = (True, "")
        if "live" in modes.values():
            live_ok, live_why = _live_allowed(user_id)

        for index in CFG.INDICES:
            icfg = CFG.index_cfg(cfg, index)
            mode = modes[index]
            if not icfg.get("enabled"):
                out[index] = {"state": "switched off", "mode": mode}
                continue
            sc = latest_score(db, index, now, cfg["score_max_age_min"])
            # each index trades on its OWN score: NIFTY's score never opens a SENSEX trade
            out[index] = {"score": sc.get("score"), "score_time": sc.get("time"),
                          "score_ok": sc["ok"], "why": sc.get("why"), "mode": mode,
                          "call_at": icfg["call_threshold"], "put_at": icfg["put_threshold"]}
            if not sc["ok"]:
                continue
            want = []
            if sc["score"] >= icfg["call_threshold"]:
                want.append("CE")
            if sc["score"] <= icfg["put_threshold"]:
                want.append("PE")
            # Opt-in Scalper-style confirmation: require the last N tape rows to all
            # meet the directional threshold. When disabled or N == 1, the behaviour
            # is identical to before (single-candle entry on the latest reading).
            conf = icfg.get("confirm") or {}
            if conf.get("enabled") and int(conf.get("candles", 1)) > 1:
                n = int(conf["candles"])
                filtered = []
                for side in want:
                    thr = icfg["call_threshold"] if side == "CE" else icfg["put_threshold"]
                    c = confirmed(db, index, now.date(), side, thr, n)
                    if c["ok"]:
                        filtered.append(side)
                    else:
                        out[index][side] = f"confirm {n}c: {c['why']}"
                want = filtered
            for side in want:
                row = (db.query(OIAutoPosition)
                         .filter(OIAutoPosition.user_id == user_id,
                                 OIAutoPosition.index_key == index,
                                 OIAutoPosition.side == side,
                                 OIAutoPosition.signal_date == now.date()).first())
                if row is not None and row.state != "FAILED":
                    continue                       # this side is done for the day
                if row is not None:
                    if (row.entry_attempts or 0) >= cfg["max_entry_attempts"]:
                        continue
                    last = row.entry_placed_at or row.updated_at
                    if last and now - last < timedelta(seconds=60):
                        continue
                if mode == "live" and not live_ok:
                    out[index][side] = f"live order refused: {live_why}"
                    continue
                out[index][side] = self._open(db, user_id, broker, cfg, now, index, side,
                                              sc, row, icfg, mode)
        return out

    def _open(self, db, user_id, broker, cfg, now, index, side, sc, row, icfg,
              mode: str) -> str:
        from core.models import OIAutoPosition
        spot_px = CT.spot(broker, index) or sc.get("spot")
        if not spot_px:
            return "no index price"
        c = CT.resolve(broker, index, side, spot_px, icfg["expiry_kind"],
                       int(icfg.get("itm_points") or 0), now.date())
        if not c["ok"]:
            return c["why"]
        lots = int(icfg.get("lots") or 1)
        qty = lots * c["lot_size"]

        if row is None:
            row = OIAutoPosition(user_id=user_id, index_key=index, side=side,
                                 signal_date=now.date(), entry_attempts=0, events=[])
            db.add(row)
        row.mode = mode
        row.state = "PENDING_ENTRY"
        row.signal_minute = sc["minute"]
        row.signal_score = sc["score"]
        row.signal_spot = spot_px
        row.tradingsymbol = c["tradingsymbol"]
        row.exchange = c["exchange"]
        row.instrument_token = c["instrument_token"]
        row.strike = c["strike"]
        row.expiry = c["expiry"]
        row.lot_size = c["lot_size"]
        row.lots = lots
        row.qty = qty
        tgt = dict(icfg["target"])
        row.target_multiple = float(tgt["value"]) if tgt["kind"] == "multiple" else None
        row.exit_spec = {"target": tgt, "stop": dict(icfg["stop"])}
        row.entry_attempts = (row.entry_attempts or 0) + 1
        row.entry_placed_at = now
        row.entry_order_id = None
        row.needs_attention = False
        row.attention = None
        try:
            db.flush()                              # we need the id for the tag
        except Exception as exc:
            # the unique constraint caught a race with another process: the side is taken
            db.rollback()
            return f"another entry for {index} {side} today already exists ({exc.__class__.__name__})"
        row.entry_tag = f"OIB{row.id}"
        _ev(row, "SIGNAL", score=sc["score"], at_minute=sc["time"], spot=spot_px,
            contract=c["tradingsymbol"], strike_choice=c["moneyness"], atm=c["atm"],
            exits=CFG.describe_exits(icfg), qty=qty, mode=mode,
            attempt=row.entry_attempts)
        db.commit()                                 # intent is durable before the order

        if row.mode == "paper":
            q = _quote(broker, [(row.exchange, row.tradingsymbol)]).get(row.tradingsymbol, {})
            px = q.get("ask") or q.get("ltp")
            if not px:
                row.state = "FAILED"
                _ev(row, "PAPER_NO_PRICE", why="no ask or last price for the contract")
                db.commit()
                return "paper: no price for the contract"
            self._filled(db, row, float(px), qty, now, order_id=f"PAPER-{row.entry_tag}")
            row.gtt_id = f"PAPER-{'OCO' if row.stop_price else 'GTT'}-{row.id}"
            row.gtt_status = "simulated"
            _ev(row, "GTT_SIMULATED", target=row.target_price, stop=row.stop_price)
            db.commit()
            return f"paper: bought {row.tradingsymbol} at {row.entry_price}"

        # live
        try:
            from core.broker import Exchange, OrderRequest, OrderSide, OrderType, ProductType
            req = OrderRequest(
                tradingsymbol=row.tradingsymbol,
                exchange=Exchange.BFO if row.exchange == "BFO" else Exchange.NFO,
                side=OrderSide.BUY, quantity=int(qty), order_type=OrderType.MARKET,
                product=ProductType.NRML, tag=row.entry_tag)
            resp = broker.place_order(req)
            oid = getattr(resp, "order_id", None) or (resp or {}).get("order_id")
            if not oid:
                raise RuntimeError("the broker returned no order id")
            row.entry_order_id = str(oid)
            _ev(row, "ENTRY_SENT", order_id=str(oid), tag=row.entry_tag)
            db.commit()
            try:
                from core import notify as _NOTIFY
                _NOTIFY.notify_strategy_order(
                    "oi_autotrade",
                    (f"🚀 <b>Auto Trade · {row.index_key} {row.side}</b>\n"
                     f"BUY {row.tradingsymbol} · qty {qty}\n"
                     f"Order {oid} · tag {row.entry_tag}\n"
                     f"Position #{row.id}"),
                )
            except Exception:
                pass
            return f"live: buy sent, order {oid}"
        except Exception as exc:
            row.state = "FAILED"
            _ev(row, "ENTRY_REFUSED", why=str(exc)[:300])
            db.commit()
            logger.error("oi autotrade entry refused (#%s): %s", row.id, exc)
            return f"live order refused: {str(exc)[:160]}"

    def _filled(self, db, row, avg: float, qty: int, now: datetime, order_id: str) -> None:
        row.entry_price = round(float(avg), 2)
        row.qty = int(qty)
        row.entry_time = now
        row.entry_order_id = row.entry_order_id or order_id
        spec = row.exit_spec or {"target": {"kind": "multiple",
                                            "value": float(row.target_multiple or 2.0)},
                                 "stop": {"enabled": False}}
        row.target_price = CFG.target_price(row.entry_price, spec.get("target") or {})
        row.stop_price = CFG.stop_price(row.entry_price, spec.get("stop") or {})
        row.peak_price = row.entry_price
        row.ltp = row.entry_price
        row.ltp_at = now
        row.state = "OPEN"
        _ev(row, "FILLED", price=row.entry_price, qty=row.qty, order_id=row.entry_order_id,
            target=row.target_price, stop=row.stop_price)

    # ── managing what is open ──
    def _manage(self, db, user_id, broker, cfg, now, active, snap) -> list:
        if not active:
            return []
        quotes = _quote(broker, [(p.exchange, p.tradingsymbol) for p in active
                                 if p.tradingsymbol and p.exchange])
        done = []
        for pos in active:
            try:
                q = quotes.get(pos.tradingsymbol or "", {})
                if q.get("ltp"):
                    pos.ltp = q["ltp"]
                    pos.ltp_at = now
                    if pos.state == "OPEN":
                        pos.peak_price = max(float(pos.peak_price or 0), q["ltp"])
                if pos.state == "PENDING_ENTRY":
                    self._settle_entry(db, broker, cfg, now, pos, snap)
                elif pos.state == "EXIT_PENDING":
                    self._settle_exit(db, broker, cfg, now, pos, snap)
                elif pos.state == "OPEN":
                    self._manage_open(db, user_id, broker, cfg, now, pos, q, snap)
                db.commit()
                done.append({"id": pos.id, "state": pos.state})
            except Exception as exc:
                db.rollback()
                logger.exception("oi autotrade: managing #%s failed", pos.id)
                done.append({"id": pos.id, "error": str(exc)[:160]})
        return done

    def _settle_entry(self, db, broker, cfg, now, pos, snap) -> None:
        if pos.mode == "paper":
            # a paper entry is filled at the moment it is taken; a leftover is a crash remnant
            pos.state = "FAILED"
            _ev(pos, "PAPER_ORPHAN", why="a paper entry was left pending — closed as failed")
            return
        o = snap.order(order_id=pos.entry_order_id, tag=pos.entry_tag)
        if o is None:
            if snap.orders() is None:
                return                              # broker unreachable — try next tick
            started = pos.entry_placed_at or pos.updated_at or now
            if now - started > LOST_ORDER_GRACE:
                pos.state = "FAILED"
                _attention(pos, "no order with this id or tag exists at the broker — the "
                                "entry never reached Zerodha. Nothing is held.")
            return
        if not pos.entry_order_id:
            pos.entry_order_id = str(o.get("order_id"))
            _ev(pos, "ENTRY_RECOVERED", order_id=pos.entry_order_id, via="tag")
        status = str(o.get("status") or "").upper()
        filled = int(o.get("filled_quantity") or 0)
        avg = float(o.get("average_price") or 0)
        if status == "COMPLETE" and filled > 0 and avg > 0:
            self._filled(db, pos, avg, filled, now, pos.entry_order_id)
            self._arm_gtt(broker, pos, snap)
            return
        if status in ("REJECTED", "CANCELLED"):
            if filled > 0 and avg > 0:
                self._filled(db, pos, avg, filled, now, pos.entry_order_id)
                _ev(pos, "PARTIAL_FILL", filled=filled, status=status)
                self._arm_gtt(broker, pos, snap)
            else:
                pos.state = "FAILED"
                _ev(pos, "ENTRY_" + status, why=o.get("status_message"))
            return
        # still working: cancel the remainder once it has waited long enough
        placed = pos.entry_placed_at or now
        if (now - placed).total_seconds() > cfg["fill_timeout_s"]:
            try:
                broker.cancel_order(pos.entry_order_id)
                _ev(pos, "ENTRY_CANCEL_REQUESTED", after_s=int((now - placed).total_seconds()),
                    filled_so_far=filled)
            except Exception as exc:
                _ev(pos, "ENTRY_CANCEL_FAILED", why=str(exc)[:200])

    def _arm_gtt(self, broker, pos, snap) -> None:
        """Place the target GTT for a live position. Never for paper."""
        if pos.mode != "live":
            return
        last_try = _gtt_retry_at.get(pos.id, 0)
        if pos.gtt_status == "failed" and _time.time() - last_try < GTT_RETRY_EVERY_S:
            return
        _gtt_retry_at[pos.id] = _time.time()
        q = _quote(broker, [(pos.exchange, pos.tradingsymbol)]).get(pos.tradingsymbol, {})
        ltp = q.get("ltp") or pos.entry_price
        if ltp and float(ltp) >= float(pos.target_price):
            # it ran through the target before the GTT could be placed: sell now
            _ev(pos, "TARGET_BEFORE_GTT", ltp=ltp, target=pos.target_price)
            self._send_exit(broker, pos, "TARGET", snap, skip_gtt=True)
            return
        if pos.stop_price and ltp and float(ltp) <= float(pos.stop_price):
            # it fell through the stop before the GTT could be placed: sell now
            _ev(pos, "STOP_BEFORE_GTT", ltp=ltp, stop=pos.stop_price)
            self._send_exit(broker, pos, "STOP", snap, skip_gtt=True)
            return
        try:
            if pos.stop_price:
                gid = _place_oco(broker, pos, float(ltp))
            else:
                gid = broker.place_gtt(tradingsymbol=pos.tradingsymbol, exchange=pos.exchange,
                                       trigger_price=float(pos.target_price),
                                       last_price=float(ltp), quantity=int(pos.qty),
                                       side="SELL", product="NRML", order_type="LIMIT",
                                       price=float(pos.target_price))
            pos.gtt_id = str(gid)
            pos.gtt_status = "active"
            _ev(pos, "GTT_PLACED", gtt_id=pos.gtt_id, kind="OCO" if pos.stop_price else "single",
                trigger=pos.target_price, stop=pos.stop_price, qty=pos.qty)
            # Only the "could not be placed" problem is solved by placing it. A sell that RMS
            # rejected is a different signal about the account and stays flagged.
            if pos.needs_attention and (pos.attention or "").startswith(GTT_PLACE_FAILED):
                pos.needs_attention = False
                pos.attention = None
                _ev(pos, "ATTENTION_CLEARED", why="the target GTT is in place")
        except Exception as exc:
            pos.gtt_id = None
            pos.gtt_status = "failed"
            _attention(pos, f"{GTT_PLACE_FAILED} ({str(exc)[:160]}). The desk is watching "
                            f"the price itself and will retry the GTT.")

    def _manage_open(self, db, user_id, broker, cfg, now, pos, q, snap) -> None:
        now_min = now.hour * 60 + now.minute
        today = now.date()

        # expired without being squared off — the app was not running on expiry day
        if pos.expiry and pos.expiry < today:
            if pos.mode == "live":
                held = snap.net_qty(pos.tradingsymbol)
                if held is None:
                    return
                if held <= 0:
                    self._closed(pos, float(pos.ltp or 0), "EXPIRED", now)
                    _attention(pos, "the contract expired before the desk could square it off "
                                    "— the exchange settled it. The exit price shown is the "
                                    "last mark, not the settlement value.")
                    return
                _attention(pos, "the contract is past expiry but Zerodha still shows it held "
                                "— check the account.")
                return
            self._closed(pos, float(pos.ltp or 0), "EXPIRED", now)
            _ev(pos, "PAPER_EXPIRED", why="past expiry; closed at the last mark")
            return

        # expiry-day square-off
        if pos.expiry == today and now_min >= cfg["squareoff"]:
            if pos.mode == "paper":
                px = q.get("bid") or q.get("ltp") or pos.ltp or pos.entry_price
                self._closed(pos, float(px), "EXPIRY", now)
            else:
                self._send_exit(broker, pos, "EXPIRY", snap)
            return

        if pos.mode == "paper":
            self._paper_exits(broker, now, pos, q)
            return
        self._reconcile_live(broker, now, pos, q, snap)

    def _paper_exits(self, broker, now, pos, q) -> None:
        """Would the GTT have fired? Read the minute candles since entry, not just the LTP —
        a spike between two ticks still fills a real GTT. Within one candle the STOP is tested
        before the target: a candle's high and low carry no order, so the costlier reading is
        the honest one. A candle that opens below the stop fills at that open."""
        target = float(pos.target_price)
        stop = float(pos.stop_price) if pos.stop_price else None
        hit_px, hit_at, hit_why = None, None, None
        last = _paper_candle_at.get(pos.id, 0)
        if pos.instrument_token and _time.time() - last >= PAPER_CANDLE_EVERY_S:
            _paper_candle_at[pos.id] = _time.time()
            try:
                frm = _paper_scanned_to.get(pos.id) or (pos.entry_time + timedelta(minutes=1))
                rows = broker.get_historical_data(int(pos.instrument_token), frm, now, "minute") or []
                if rows:
                    last_dt = rows[-1].get("date")
                    if isinstance(last_dt, datetime):
                        _paper_scanned_to[pos.id] = last_dt.replace(tzinfo=None)
                for r in rows:
                    if hit_px is not None:
                        break
                    h = float(r.get("high") or 0)
                    lo = float(r.get("low") or h)
                    op = float(r.get("open") or h)
                    pos.peak_price = max(float(pos.peak_price or 0), h)
                    if stop is not None and lo <= stop:
                        hit_px, hit_at, hit_why = min(stop, op) if op > 0 else stop, r.get("date"), "STOP"
                    elif h >= target:
                        hit_px, hit_at, hit_why = target, r.get("date"), "TARGET"
            except Exception as exc:
                logger.debug("paper candles failed for #%s: %s", pos.id, exc)
        ltp = q.get("ltp")
        if hit_px is None and ltp and stop is not None and float(ltp) <= stop:
            hit_px, hit_at, hit_why = float(ltp), now, "STOP"
        if hit_px is None and ltp and float(ltp) >= target:
            hit_px, hit_at, hit_why = target, now, "TARGET"
        if hit_px is not None:
            when = hit_at if isinstance(hit_at, datetime) else now
            if getattr(when, "tzinfo", None) is not None:
                when = when.replace(tzinfo=None)
            self._closed(pos, hit_px, hit_why, when)

    def _reconcile_live(self, broker, now, pos, q, snap) -> None:
        gtts = snap.gtts()
        if gtts is None:
            return                                   # cannot see the broker this tick
        g = gtts.get(str(pos.gtt_id)) if pos.gtt_id else None
        status = str((g or {}).get("status") or "").lower() if g else None
        if pos.gtt_status != status and status:
            pos.gtt_status = status
            _ev(pos, "GTT_STATUS", status=status)

        if status == "triggered":
            oid, leg = self._gtt_fired(g)
            o = snap.order(order_id=oid) if oid else None
            if o is not None:
                st = str(o.get("status") or "").upper()
                if st == "COMPLETE":
                    ref = pos.target_price if leg == "TARGET" else pos.stop_price
                    self._closed(pos, float(o.get("average_price") or ref or 0),
                                 leg, now, order_id=str(oid))
                    return
                if st in ("REJECTED", "CANCELLED"):
                    _attention(pos, f"the {leg.lower()} GTT fired but its sell order was "
                                    f"{st.lower()} ({o.get('status_message')}). Re-arming the "
                                    f"exits.")
                    pos.gtt_id = None
                    self._arm_gtt(broker, pos, snap)
                    return
                pos.state = "EXIT_PENDING"
                pos.exit_order_id = str(oid)
                pos.exit_reason = leg
                pos.exit_placed_at = now
                _ev(pos, f"{leg}_ORDER_WORKING", order_id=str(oid), status=st)
                return

        held = snap.net_qty(pos.tradingsymbol)
        if held is not None and held <= 0:
            # Zerodha holds none of it. Either the GTT filled and we missed the status, or it
            # was closed by hand in Kite. Find the sell, if there is one, for the price.
            sell = self._find_sell(snap, pos)
            px = float((sell or {}).get("average_price") or pos.ltp or pos.target_price)
            tol = max(1.0, 0.01 * px)
            near_target = abs(px - float(pos.target_price)) <= tol
            # a stop leg sells up to STOP_LIMIT_BUFFER under its trigger
            near_stop = bool(pos.stop_price) and (
                float(pos.stop_price) * (1 - STOP_LIMIT_BUFFER) - tol <= px
                <= float(pos.stop_price) + tol)
            why = "TARGET" if near_target else "STOP" if near_stop else "EXTERNAL"
            self._closed(pos, px, why, now, order_id=(sell or {}).get("order_id"))
            if why == "EXTERNAL":
                _attention(pos, "the position was closed outside the desk (manually in Kite?)")
            return

        if status in (None, "", "cancelled", "deleted", "disabled", "expired", "rejected"):
            if held is not None and held > 0:
                if status:
                    _ev(pos, "GTT_LOST", status=status)
                pos.gtt_id = None
                self._arm_gtt(broker, pos, snap)
            # no GTT and price through an exit: take it ourselves
            if not pos.gtt_id and q.get("ltp"):
                if float(q["ltp"]) >= float(pos.target_price):
                    self._send_exit(broker, pos, "TARGET", snap, skip_gtt=True)
                elif pos.stop_price and float(q["ltp"]) <= float(pos.stop_price):
                    self._send_exit(broker, pos, "STOP", snap, skip_gtt=True)

    @staticmethod
    def _gtt_fired(g: dict) -> tuple[Optional[str], str]:
        """The order a triggered GTT placed, and which exit it was. In an OCO the legs are in
        ascending trigger order — the stop first, the target second."""
        orders = (g or {}).get("orders") or []
        two_leg = len(orders) >= 2 or "two" in str((g or {}).get("type") or "").lower()
        for i, o in enumerate(orders):
            res = (o or {}).get("result") or {}
            oid = ((res.get("order_result") or {}).get("order_id")) or res.get("order_id")
            if oid:
                return str(oid), ("STOP" if (two_leg and i == 0) else "TARGET")
        return None, "TARGET"

    @staticmethod
    def _find_sell(snap, pos) -> Optional[dict]:
        sells = [o for o in snap.orders() or []
                 if o.get("tradingsymbol") == pos.tradingsymbol
                 and str(o.get("transaction_type")).upper() == "SELL"
                 and str(o.get("status")).upper() == "COMPLETE"]
        return sells[-1] if sells else None

    # ── exits ──
    def _send_exit(self, broker, pos, reason: str, snap, skip_gtt: bool = False) -> str:
        """Cancel the GTT, confirm what is held, then sell no more than that."""
        if pos.state == "EXIT_PENDING":
            return "an exit is already working"
        if not skip_gtt and pos.gtt_id and not str(pos.gtt_id).startswith("PAPER"):
            try:
                broker.delete_gtt(pos.gtt_id)
                _ev(pos, "GTT_CANCEL_REQUESTED", gtt_id=pos.gtt_id)
            except Exception as exc:
                _ev(pos, "GTT_CANCEL_FAILED", why=str(exc)[:200])
            # re-read: did it fire while we were cancelling it?
            snap._gtts = None
            g = (snap.gtts() or {}).get(str(pos.gtt_id))
            st = str((g or {}).get("status") or "").lower()
            if st == "triggered":
                _ev(pos, "GTT_FIRED_DURING_CANCEL")
                return "the target fired while cancelling — reconciling instead of selling"
            if st == "active":
                _attention(pos, "the GTT is still active after cancelling — exit postponed so "
                                "the position cannot be sold twice")
                return "GTT still active; not selling"
            pos.gtt_status = "cancelled"

        snap._net = None
        held = snap.net_qty(pos.tradingsymbol)
        if held is None:
            _ev(pos, "EXIT_DEFERRED", why="could not read positions from the broker")
            return "could not confirm the holding; will retry"
        sell_qty = min(int(pos.qty), int(held))
        if sell_qty <= 0:
            self._closed(pos, float(pos.ltp or 0), "EXTERNAL", IX.now_ist())
            _attention(pos, "nothing is held at the broker for this position — closed without "
                            "selling, so no short could be opened")
            return "nothing held; closed without selling"
        if sell_qty < int(pos.qty):
            _ev(pos, "EXIT_QTY_CAPPED", ours=pos.qty, held=held)
        try:
            from core.broker import Exchange, OrderRequest, OrderSide, OrderType, ProductType
            req = OrderRequest(
                tradingsymbol=pos.tradingsymbol,
                exchange=Exchange.BFO if pos.exchange == "BFO" else Exchange.NFO,
                side=OrderSide.SELL, quantity=int(sell_qty), order_type=OrderType.MARKET,
                product=ProductType.NRML, tag=f"OIX{pos.id}")
            resp = broker.place_order(req)
            oid = getattr(resp, "order_id", None) or (resp or {}).get("order_id")
            if not oid:
                raise RuntimeError("the broker returned no order id")
            pos.state = "EXIT_PENDING"
            pos.exit_order_id = str(oid)
            pos.exit_reason = reason
            pos.exit_placed_at = IX.now_ist()
            _ev(pos, "EXIT_SENT", order_id=str(oid), qty=sell_qty, reason=reason)
            try:
                from core import notify as _NOTIFY
                _entry_px = (f"₹{float(pos.entry_price):.2f}"
                             if pos.entry_price is not None else "—")
                _ltp_txt = (f"₹{float(pos.ltp):.2f}" if pos.ltp is not None else "—")
                _NOTIFY.notify_strategy_order(
                    "oi_autotrade",
                    (f"🏁 <b>Auto Trade · {pos.index_key} {pos.side} exit</b>\n"
                     f"SELL {pos.tradingsymbol} · qty {sell_qty}\n"
                     f"Entry {_entry_px} · LTP {_ltp_txt}\n"
                     f"Reason {reason} · order {oid} · Position #{pos.id}"),
                )
            except Exception:
                pass
            return f"sell sent, order {oid}"
        except Exception as exc:
            _attention(pos, f"the {reason.lower()} sell was refused: {str(exc)[:200]}. The "
                            f"position is still open and the target GTT is cancelled — "
                            f"the desk will re-arm it.")
            pos.gtt_id = None
            return f"sell refused: {str(exc)[:160]}"

    def _settle_exit(self, db, broker, cfg, now, pos, snap) -> None:
        o = snap.order(order_id=pos.exit_order_id)
        if o is None:
            # Zerodha's get_orders() only returns TODAY's orders. If the exit was
            # placed on an earlier day, the record has rolled off and snap.order()
            # can never find it again — the position would stay EXIT_PENDING forever.
            # Fall back to the broker's current net holding: if zero of our symbol
            # is held, the exit must have filled (ours or someone's); close at the
            # last known price with a recovered-exit note. If we still hold it, the
            # sell never worked — revert to OPEN so the user can try again.
            if snap.orders() is None:
                return                              # broker unreachable — try next tick
            placed = pos.exit_placed_at or pos.updated_at or now
            try:
                age = (now - placed).total_seconds() if placed else 0
            except Exception:
                age = 0
            if age < 300:                           # 5-min grace for brand-new orders
                return
            held = snap.net_qty(pos.tradingsymbol or "")
            if held is None:
                return                              # positions unreachable — try next tick
            if held <= 0:
                px = float(pos.ltp or pos.entry_price or 0)
                self._closed(pos, px, pos.exit_reason or "RECOVERED", now,
                             order_id=pos.exit_order_id)
                _attention(pos, "the exit order was no longer visible at the broker and "
                                "nothing is held — closed at the last known price")
            else:
                pos.state = "OPEN"
                pos.exit_order_id = None
                _attention(pos, "the exit order could not be found at the broker but the "
                                "position is still held — reverted to open; retry the exit")
            return
        st = str(o.get("status") or "").upper()
        if st not in ("COMPLETE", "REJECTED", "CANCELLED"):
            # A sell priced 5% under the LTP that has not filled means the price fell through
            # it. Cancel it; the next tick sees CANCELLED, reopens the position and the exit
            # condition (expiry, target, manual retry) sends a fresh one at the new price.
            placed = pos.exit_placed_at or now
            if (now - placed).total_seconds() > cfg["fill_timeout_s"]:
                try:
                    broker.cancel_order(pos.exit_order_id)
                    _ev(pos, "EXIT_CANCEL_REQUESTED",
                        after_s=int((now - placed).total_seconds()))
                except Exception as exc:
                    _ev(pos, "EXIT_CANCEL_FAILED", why=str(exc)[:200])
            return
        if st == "COMPLETE":
            self._closed(pos, float(o.get("average_price") or pos.ltp or 0),
                         pos.exit_reason or "EXIT", now, order_id=pos.exit_order_id)
            return
        if st in ("REJECTED", "CANCELLED"):
            pos.state = "OPEN"
            pos.exit_order_id = None
            _attention(pos, f"the exit order was {st.lower()} ({o.get('status_message')}) — "
                            f"the position is still open")
            if not pos.gtt_id:
                self._arm_gtt(broker, pos, snap)

    def _closed(self, pos, price: float, reason: str, when: datetime,
                order_id: Optional[str] = None) -> None:
        pos.state = "CLOSED"
        pos.exit_price = round(float(price), 2)
        pos.exit_reason = reason
        pos.exit_time = when
        if order_id:
            pos.exit_order_id = str(order_id)
        pos.realised_pnl = round((pos.exit_price - float(pos.entry_price or 0)) * int(pos.qty or 0), 2)
        _ev(pos, "CLOSED", price=pos.exit_price, reason=reason, pnl=pos.realised_pnl,
            order_id=order_id)
        logger.info("oi autotrade #%s closed %s at %s (%s) pnl %s",
                    pos.id, pos.tradingsymbol, pos.exit_price, reason, pos.realised_pnl)

    # ── change the target / stop of an open position, from the UI ──
    def update_exits(self, db, user_id: int, broker, pos_id: int,
                     target_price: Optional[float], stop_price: Optional[float],
                     clear_stop: bool = False) -> dict:
        """Move the exits of one open position. Live: the old GTT is cancelled and confirmed
        gone BEFORE the new one is placed, so two exits can never rest at once; if the old one
        fired in the meantime, nothing is changed."""
        from core.models import OIAutoPosition
        lock = _lock_for(user_id)
        with lock:
            pos = (db.query(OIAutoPosition)
                     .filter(OIAutoPosition.id == pos_id,
                             OIAutoPosition.user_id == user_id).first())
            if pos is None:
                raise ValueError("no such position")
            if pos.state != "OPEN":
                raise ValueError("only an open position's exits can be changed")
            new_t = round_tick(float(target_price)) if target_price is not None else float(pos.target_price)
            new_s = (None if clear_stop else
                     round_tick(float(stop_price)) if stop_price is not None else pos.stop_price)
            q = _quote(broker, [(pos.exchange, pos.tradingsymbol)]).get(pos.tradingsymbol, {}) \
                if broker else {}
            ltp = q.get("ltp") or pos.ltp
            if new_t <= 0:
                raise ValueError("the target must be above zero")
            if ltp and new_t <= float(ltp):
                raise ValueError(f"the target {new_t:g} is at or below the current price "
                                 f"{float(ltp):g} — use Square off to exit now")
            if new_s is not None:
                if new_s <= 0:
                    raise ValueError("the stop must be above zero")
                if new_s >= new_t:
                    raise ValueError("the stop must be below the target")
                if ltp and new_s >= float(ltp):
                    raise ValueError(f"the stop {new_s:g} is at or above the current price "
                                     f"{float(ltp):g} — use Square off to exit now")
            old_t, old_s = pos.target_price, pos.stop_price
            if pos.mode == "live":
                if broker is None:
                    raise ValueError("Zerodha is not connected")
                ok, why = _live_allowed(user_id)
                if not ok:
                    raise ValueError(f"live change refused: {why}")
                snap = Snapshot(broker)
                if pos.gtt_id and not str(pos.gtt_id).startswith("PAPER"):
                    try:
                        broker.delete_gtt(pos.gtt_id)
                    except Exception as exc:
                        raise ValueError(f"could not cancel the current GTT: {exc}") from None
                    g = (snap.gtts() or {}).get(str(pos.gtt_id))
                    st = str((g or {}).get("status") or "").lower()
                    if st == "triggered":
                        _ev(pos, "EXIT_CHANGE_ABORTED", why="the existing GTT fired first")
                        db.commit()
                        raise ValueError("the existing GTT fired before it could be changed — "
                                         "the position is being exited; nothing was changed")
                    if st == "active":
                        raise ValueError("the existing GTT is still active after cancelling — "
                                         "nothing was changed")
                pos.target_price, pos.stop_price = new_t, new_s
                pos.gtt_id, pos.gtt_status = None, None
                _gtt_retry_at.pop(pos.id, None)
                self._arm_gtt(broker, pos, snap)
            else:
                pos.target_price, pos.stop_price = new_t, new_s
                pos.gtt_id = f"PAPER-{'OCO' if new_s else 'GTT'}-{pos.id}"
            _ev(pos, "EXITS_CHANGED", target_from=old_t, target_to=new_t,
                stop_from=old_s, stop_to=new_s, gtt_id=pos.gtt_id)
            db.commit()
            return {"ok": True, "message": f"target {new_t:g}"
                                           + (f", stop {new_s:g}" if new_s else ", no stop"),
                    "position": serialize(pos)}

    # ── manual square-off, from the UI ──
    def square_off(self, db, user_id: int, broker, pos_id: int) -> dict:
        from core.models import OIAutoPosition
        lock = _lock_for(user_id)
        with lock:
            pos = (db.query(OIAutoPosition)
                     .filter(OIAutoPosition.id == pos_id,
                             OIAutoPosition.user_id == user_id).first())
            if pos is None:
                raise ValueError("no such position")
            if pos.state != "OPEN":
                raise ValueError(f"only an open position can be squared off (this one is "
                                 f"{pos.state.lower().replace('_', ' ')})")
            now = IX.now_ist()
            _ev(pos, "MANUAL_SQUAREOFF_REQUESTED")
            if pos.mode == "paper":
                q = _quote(broker, [(pos.exchange, pos.tradingsymbol)]).get(pos.tradingsymbol, {}) \
                    if broker else {}
                px = q.get("bid") or q.get("ltp") or pos.ltp or pos.entry_price
                self._closed(pos, float(px), "MANUAL", now)
                db.commit()
                return {"ok": True, "message": f"paper position closed at {pos.exit_price}",
                        "position": serialize(pos)}
            if broker is None:
                raise ValueError("Zerodha is not connected")
            ok, why = _live_allowed(user_id)
            if not ok:
                raise ValueError(f"live exit refused: {why}")
            msg = self._send_exit(broker, pos, "MANUAL", Snapshot(broker))
            db.commit()
            return {"ok": pos.state in ("EXIT_PENDING", "CLOSED"), "message": msg,
                    "position": serialize(pos)}


ENGINE = Engine()


# ── read side ───────────────────────────────────────────────────────────────
def order_tags(db, user_id: int) -> dict:
    """{zerodha order id: tag} for every LIVE order this desk is responsible for — so Trade
    History can label them. The buy carries its own tag (OIB<id>) and a desk sell carries
    OIX<id>, but a sell fired by a GTT reaches Zerodha with NO tag (GTT orders cannot carry
    one); it is matched here by the order id the desk recorded when the GTT fired and given
    OIG<id>. A position closed by hand in Kite (EXTERNAL) is not claimed — that sell was yours.
    Display only: nothing at Zerodha is changed."""
    from core.models import OIAutoPosition
    out: dict = {}
    rows = (db.query(OIAutoPosition.id, OIAutoPosition.entry_order_id, OIAutoPosition.entry_tag,
                     OIAutoPosition.exit_order_id, OIAutoPosition.exit_reason)
              .filter(OIAutoPosition.user_id == user_id, OIAutoPosition.mode == "live").all())
    for pid, eid, etag, xid, why in rows:
        if eid and not str(eid).startswith("PAPER"):
            out[str(eid)] = etag or f"OIB{pid}"
        if xid and not str(xid).startswith("PAPER") and why != "EXTERNAL":
            out[str(xid)] = f"OIG{pid}"
    return out


def serialize(p) -> dict:
    now = IX.now_ist()
    open_ = p.state in ACTIVE
    ref = p.ltp if open_ else p.exit_price
    unreal = (round((float(p.ltp) - float(p.entry_price)) * int(p.qty), 2)
              if open_ and p.ltp and p.entry_price and p.qty else None)
    held_days = ((now.date() - p.entry_time.date()).days if p.entry_time else None)
    return {
        "id": p.id, "index": p.index_key, "side": p.side, "mode": p.mode, "state": p.state,
        "signal_date": p.signal_date.isoformat() if p.signal_date else None,
        "signal_time": hhmm(p.signal_minute) if p.signal_minute is not None else None,
        "signal_score": p.signal_score, "signal_spot": p.signal_spot,
        "symbol": p.tradingsymbol, "exchange": p.exchange, "strike": p.strike,
        "expiry": p.expiry.isoformat() if p.expiry else None,
        "dte": (p.expiry - now.date()).days if p.expiry else None,
        "lot_size": p.lot_size, "lots": p.lots, "qty": p.qty,
        "entry_order_id": p.entry_order_id, "entry_tag": p.entry_tag,
        "entry_attempts": p.entry_attempts,
        "entry_price": p.entry_price,
        "entry_time": p.entry_time.strftime("%Y-%m-%d %H:%M") if p.entry_time else None,
        "held_days": held_days,
        "target_multiple": p.target_multiple, "target_price": p.target_price,
        "stop_price": p.stop_price,
        "to_stop_pct": (round((float(ref) - float(p.stop_price)) / float(ref) * 100, 1)
                        if open_ and ref and p.stop_price else None),
        "exit_rule": (CFG.describe_exits({"target": (p.exit_spec or {}).get("target"),
                                          "stop": (p.exit_spec or {}).get("stop")})
                      if p.exit_spec else (f"target {p.target_multiple:g}x premium, no stop"
                                           if p.target_multiple else None)),
        "gtt_id": p.gtt_id, "gtt_status": p.gtt_status,
        "ltp": p.ltp, "ltp_at": p.ltp_at.strftime("%H:%M:%S") if p.ltp_at else None,
        "peak_price": p.peak_price,
        "to_target_pct": (round((float(p.target_price) - float(ref)) / float(ref) * 100, 1)
                          if open_ and ref and p.target_price else None),
        "unrealised_pnl": unreal,
        "exit_order_id": p.exit_order_id, "exit_price": p.exit_price,
        "exit_time": p.exit_time.strftime("%Y-%m-%d %H:%M") if p.exit_time else None,
        "exit_reason": p.exit_reason, "realised_pnl": p.realised_pnl,
        "needs_attention": bool(p.needs_attention), "attention": p.attention,
        "events": p.events or [],
    }


def dashboard(db, user_id: int, broker=None) -> dict:
    from core.models import OIAutoPosition
    cfg = CFG.load(db, user_id)
    now = IX.now_ist()
    open_rows = (db.query(OIAutoPosition)
                   .filter(OIAutoPosition.user_id == user_id,
                           OIAutoPosition.state.in_(ACTIVE))
                   .order_by(OIAutoPosition.entry_time.desc().nullslast(),
                             OIAutoPosition.id.desc()).all())
    today_rows = (db.query(OIAutoPosition)
                    .filter(OIAutoPosition.user_id == user_id,
                            OIAutoPosition.signal_date == now.date()).all())
    sides = {}
    for idx in CFG.INDICES:
        sides[idx] = {}
        for side in ("CE", "PE"):
            r = next((x for x in today_rows if x.index_key == idx and x.side == side), None)
            if r is None:
                sides[idx][side] = {"state": "waiting", "detail": "no signal yet today"}
            elif r.state == "FAILED":
                left = max(0, cfg["max_entry_attempts"] - (r.entry_attempts or 0))
                sides[idx][side] = {"state": "failed", "id": r.id,
                                    "detail": f"{left} attempt(s) left" if left else "no attempts left"}
            else:
                sides[idx][side] = {"state": "done", "id": r.id,
                                    "detail": f"{r.state.lower().replace('_', ' ')} · "
                                              f"{r.tradingsymbol or ''}"}
    scores = {idx: latest_score(db, idx, now, cfg["score_max_age_min"]) for idx in CFG.INDICES}
    thresholds = {idx: {"call": CFG.index_cfg(cfg, idx)["call_threshold"],
                        "put": CFG.index_cfg(cfg, idx)["put_threshold"],
                        "exits": CFG.describe_exits(CFG.index_cfg(cfg, idx))}
                  for idx in CFG.INDICES}
    realised = sum(float(r.realised_pnl or 0) for r in today_rows if r.state == "CLOSED")
    unreal = sum(float((float(r.ltp) - float(r.entry_price)) * int(r.qty))
                 for r in open_rows if r.state == "OPEN" and r.ltp and r.entry_price and r.qty)
    gates = app_gates(user_id)
    live_ok, live_why = _live_allowed(user_id)
    return {
        "status": "ok", "now": now.strftime("%Y-%m-%d %H:%M:%S"),
        "connected": broker is not None,
        "config": cfg,
        "gates": {**gates, "modes": CFG.modes(cfg), "live_possible": live_ok,
                  "live_blocked_by": None if live_ok else live_why},
        "scores": scores, "sides": sides, "thresholds": thresholds,
        "indices": list(CFG.INDICES), "itm_points": {k: list(v) for k, v in CFG.ITM_POINTS.items()},
        "open": [serialize(r) for r in open_rows],
        "attention": [serialize(r) for r in open_rows if r.needs_attention],
        "today": {"realised": round(realised, 2), "unrealised": round(unreal, 2),
                  "entries": sum(1 for r in today_rows if r.state != "FAILED")},
        "last_tick": _status.get(user_id),
    }


def history(db, user_id: int, day: Optional[str] = None, limit: int = 200) -> dict:
    from core.models import OIAutoPosition
    q = db.query(OIAutoPosition).filter(OIAutoPosition.user_id == user_id)
    if day:
        q = q.filter(OIAutoPosition.signal_date == date.fromisoformat(day))
    rows = q.order_by(OIAutoPosition.signal_date.desc(), OIAutoPosition.id.desc()) \
            .limit(max(1, min(int(limit), 2000))).all()
    closed = [r for r in rows if r.state == "CLOSED"]
    wins = [r for r in closed if (r.realised_pnl or 0) > 0]
    dates = (db.query(OIAutoPosition.signal_date)
               .filter(OIAutoPosition.user_id == user_id)
               .distinct().order_by(OIAutoPosition.signal_date.desc()).limit(120).all())
    return {
        "status": "ok", "rows": [serialize(r) for r in rows],
        "dates": [d[0].isoformat() for d in dates if d[0]],
        "summary": {
            "positions": len(rows), "closed": len(closed),
            "realised": round(sum(float(r.realised_pnl or 0) for r in closed), 2),
            "win_rate": round(100.0 * len(wins) / len(closed), 1) if closed else None,
            "by_reason": {k: sum(1 for r in closed if r.exit_reason == k)
                          for k in sorted({r.exit_reason for r in closed if r.exit_reason})},
        },
    }
