"""
Gap + Score + 5-min ORB — state machine engine.

Per-index per-day state is kept ONLY in ``gso_session``. Memory holds
nothing a restart could lose. The engine is idempotent: calling ``tick``
again in the same second re-enters the same state, re-reads the same
inputs, and writes nothing new unless the state progressed.

State transitions (one row per index per date):

    WAIT_FOR_SESSION      ↓ 09:15 or later and today is a trading day
    BUILD_OPENING_RANGE   ↓ have 5 one-minute bars covering 09:15..09:19
    CLASSIFY              ↓ have closed 09:19 score + gap known
    WAIT_FOR_BREAKOUT     ↓ spot crosses ORH (LONG) or ORL (SHORT)
    ENTRY_PENDING         ↓ broker-confirmed fill
    POSITION_OPEN         ↓ 15:15 (or manual square-off)
    SQUARE_OFF_PENDING    ↓ broker-confirmed exit fill
    CLOSED

    SKIP_FLAT_GAP / SKIP_NEUTRAL_SCORE / INVALID_DATA / INVALID_OPENING_RANGE
    / INVALID_SCORE / NO_BREAKOUT / ENTRY_FAILED / EXIT_EXCEPTION
        — terminal outcome codes from the spec.

A "live" entry needs: index.mode == "live" AND the app-wide trading gates
are open AND the user's kill_switch is false. If any of those are false,
the order is paper. Mode never silently downgrades inside a running
position — the row's own ``mode`` is what wins.
"""
from __future__ import annotations

import math
import threading
import time as _time
import uuid
from datetime import date, datetime, timedelta
from typing import Optional

from core.logger import get_logger
from research.oi_lab import indices as IX
from research.gap_score_orb import config as CFG

logger = get_logger("research.gap_score_orb.engine")

TICK_SIZE = 0.05
_last_tick: dict[int, float] = {}
_user_locks: dict[int, threading.Lock] = {}
_locks_guard = threading.Lock()
_status: dict[int, dict] = {}
FAST_EVERY_S = 3.0        # during entry/exit resolution
SLOW_EVERY_S = 10.0       # idle / holding


def _lock_for(user_id: int) -> threading.Lock:
    with _locks_guard:
        return _user_locks.setdefault(user_id, threading.Lock())


def _round_tick(x: float) -> float:
    return round(round(float(x) / TICK_SIZE) * TICK_SIZE, 2)


def _hhmm(m: int) -> str:
    return f"{int(m) // 60:02d}:{int(m) % 60:02d}"


def _ev(row, what: str, **detail) -> None:
    e = {"at": IX.now_ist().strftime("%Y-%m-%d %H:%M:%S"), "what": what}
    e.update({k: v for k, v in detail.items() if v is not None})
    row.events = [*(row.events or []), e]


# ── gates ──────────────────────────────────────────────────────────────
def app_gates(user_id: int) -> dict:
    """Same gate structure Auto Trade uses, read fresh every tick."""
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


def _live_allowed(user_id: int, cfg: dict) -> tuple[bool, str]:
    if cfg.get("kill_switch"):
        return False, f"kill switch on: {cfg.get('kill_reason') or 'manual'}"
    g = app_gates(user_id)
    if not g["trading_enabled"]:
        return False, "the app has TRADING_ENABLED off"
    if g["app_paper_trade"]:
        return False, "the app itself is in paper mode (PAPER_TRADE)"
    if g["risk_fence_blocked"]:
        return False, f"risk fence: {g['risk_fence_reason']}"
    return True, ""


# ── data fetchers ──────────────────────────────────────────────────────
def _spot_now(broker, index: str) -> Optional[float]:
    """Live spot via broker get_quote. None on any failure."""
    if broker is None:
        return None
    try:
        key = IX.get(index)["spot"]
        q = (broker.get_quote([key]) or {}).get(key) or {}
        px = float(q.get("last_price") or 0.0)
        return px if px > 0 else None
    except Exception as exc:
        logger.debug("spot quote failed for %s: %s", index, exc)
        return None


def _prev_session_close(index: str, today: date, broker=None) -> Optional[float]:
    """Previous trading session's final spot at or before 15:15 (spec §3).

    Primary: market_store 1-min bars (same table Kal Ka Setup uses).
    Fallback: broker.get_historical_data on yesterday's 1-min index spot
    so the session doesn't stay stuck at INVALID_DATA when market_store
    hasn't backfilled yesterday yet.
    """
    try:
        from research.market_store import store as MS
        import pandas as pd
    except Exception:
        return None
    look_back = 10
    # primary: market_store
    for i in range(1, look_back + 1):
        cand = today - timedelta(days=i)
        try:
            d = MS.read("spot", index, cand.isoformat(), cand.isoformat(),
                        columns=["timestamp", "close"])
        except Exception:
            continue
        if d is None or d.empty:
            continue
        ts = pd.to_datetime(d["timestamp"])
        minute = ts.dt.hour * 60 + ts.dt.minute
        d = d.assign(minute=minute).sort_values("minute")
        at_or_before = d[d["minute"] <= 15 * 60 + 15]
        if at_or_before.empty:
            continue
        return float(at_or_before["close"].iloc[-1])
    # fallback: broker historical data (needs an authenticated Zerodha)
    if broker is None:
        return None
    for i in range(1, look_back + 1):
        cand = today - timedelta(days=i)
        if cand.weekday() >= 5:
            continue
        rows = _broker_minute_bars(broker, index, cand, want_minutes=None)
        if not rows:
            continue
        at_or_before = [r for r in rows if r["minute"] <= 15 * 60 + 15]
        if at_or_before:
            return float(at_or_before[-1]["close"])
    return None


def _opening_bars(index: str, today: date, broker=None,
                  allow_broker_fallback: bool = True) -> Optional[list[dict]]:
    """Five completed 1-min bars 09:15..09:19.

    Primary source: market_store (same path Kal Ka Setup uses).
    Fallback: broker.get_historical_data() — Zerodha's own 1-min candles.
    Many deployments don't ingest live spot bars into market_store in
    real time, so without this fallback TODAY always ends up
    INVALID_OPENING_RANGE until the market_store sync catches up.
    """
    want = set(range(9 * 60 + 15, 9 * 60 + 20))          # 555..559

    # ── primary: market_store ─────────────────────────────────────────
    try:
        from research.market_store import store as MS
        import pandas as pd
        d = MS.read("spot", index, today.isoformat(), today.isoformat(),
                    columns=["timestamp", "open", "high", "low", "close"])
        if d is not None and not d.empty:
            ts = pd.to_datetime(d["timestamp"])
            minute = ts.dt.hour * 60 + ts.dt.minute
            d = d.assign(minute=minute).sort_values("minute").reset_index(drop=True)
            got = {int(m): r for m, r in zip(d["minute"], d.to_dict("records"))}
            if want.issubset(got.keys()):
                return [{"minute": m,
                         "open": float(got[m]["open"]),
                         "high": float(got[m]["high"]),
                         "low":  float(got[m]["low"]),
                         "close": float(got[m]["close"])} for m in sorted(want)]
    except Exception as exc:
        logger.debug("market_store OR read failed for %s %s: %s", index, today, exc)

    # ── fallback: broker historical 1-min bars for today ──────────────
    if not allow_broker_fallback or broker is None:
        return None
    rows = _broker_minute_bars(broker, index, today, want)
    if not rows:
        return None
    return rows


# Well-known Zerodha instrument tokens for index SPOT (fallback when
# get_quote doesn't surface the token, e.g. during a cold-cache call).
_INDEX_SPOT_TOKENS = {
    "NIFTY":     256265,   # NSE:NIFTY 50
    "BANKNIFTY": 260105,   # NSE:NIFTY BANK
    "SENSEX":    265,      # BSE:SENSEX
    "FINNIFTY":  257801,   # NSE:NIFTY FIN SERVICE
    "MIDCPNIFTY": 288009,  # NSE:NIFTY MID SELECT
    "BANKEX":    274441,   # BSE:BANKEX
}


def _resolve_spot_token(broker, index: str) -> int:
    """Try get_quote first (freshest), fall back to the hardcoded token.
    Returns 0 only if both routes fail."""
    try:
        from research.oi_lab import indices as _IX
        spot_key = _IX.get(index)["spot"]
        q = ((broker.get_quote([spot_key]) or {}).get(spot_key) or {})
        tok = int(q.get("instrument_token") or 0)
        if tok > 0:
            return tok
    except Exception as exc:
        logger.debug("spot token lookup via quote failed for %s: %s", index, exc)
    return int(_INDEX_SPOT_TOKENS.get(index.upper(), 0))


def _broker_minute_bars(broker, index: str, day: date,
                        want_minutes: Optional[set] = None) -> Optional[list[dict]]:
    """Fetch 1-min index spot OHLC for ``day`` from Zerodha's historical
    API.

    ``want_minutes`` filters the returned rows to just those minute values
    (e.g. the five opening-range minutes). Pass ``None`` to get every bar
    of the day.

    Returns the sorted list or None on any failure. Failures are logged at
    WARNING so you can see them in the server log instead of silent misses.
    """
    try:
        import pandas as pd
        from datetime import datetime as _dt
    except Exception:
        return None
    tok = _resolve_spot_token(broker, index)
    if tok <= 0:
        logger.warning("gso broker fallback: no instrument token for %s", index)
        return None
    try:
        start_dt = _dt(day.year, day.month, day.day, 9, 15)
        end_dt   = _dt(day.year, day.month, day.day, 15, 30)
        # Prefer the clean broker wrapper; fall back to raw kite if the
        # project doesn't have the wrapper method for some reason.
        if hasattr(broker, "get_historical_data"):
            bars = broker.get_historical_data(tok, start_dt, end_dt, "minute")
        else:
            kite = getattr(broker, "kite", None)
            if kite is None:
                return None
            bars = kite.historical_data(tok, start_dt, end_dt, "minute", continuous=False)
    except Exception as exc:
        logger.warning("gso broker fallback: historical fetch failed %s %s: %s",
                       index, day, exc)
        return None
    if not bars:
        logger.warning("gso broker fallback: zero bars returned for %s %s", index, day)
        return None
    out: dict[int, dict] = {}
    for b in bars:
        try:
            ts = b.get("date") or b.get("timestamp")
            if ts is None:
                continue
            if hasattr(ts, "hour"):
                m = ts.hour * 60 + ts.minute
            else:
                dt_obj = pd.to_datetime(ts)
                m = int(dt_obj.hour) * 60 + int(dt_obj.minute)
            if want_minutes is not None and m not in want_minutes:
                continue
            out[int(m)] = {
                "minute": int(m),
                "open":  float(b.get("open")  or 0),
                "high":  float(b.get("high")  or 0),
                "low":   float(b.get("low")   or 0),
                "close": float(b.get("close") or 0),
            }
        except Exception:
            continue
    if want_minutes and not set(want_minutes).issubset(out.keys()):
        return None
    return [out[m] for m in sorted(out.keys())]


def _score_at_919(db, index: str, today: date, max_age_min: int,
                  now_min: int) -> dict:
    """Closed 09:19 score_close from the OI bias tape. If the 09:19 row
    isn't there yet we return {ok: False, why: ...} — caller waits."""
    from core.models import OIBiasTick
    target_min = 9 * 60 + 19
    row = (db.query(OIBiasTick)
             .filter(OIBiasTick.index_key == index,
                     OIBiasTick.trading_date == today,
                     OIBiasTick.minute == target_min,
                     OIBiasTick.score.isnot(None)).first())
    if row is None:
        # Grace: if we are already past 09:20 by more than max_age, return the
        # latest row AT OR BEFORE 09:19 (not after) so we don't act on a
        # later intra-session shift. Still not found → INVALID_SCORE.
        if now_min >= target_min + max_age_min:
            fallback = (db.query(OIBiasTick)
                          .filter(OIBiasTick.index_key == index,
                                  OIBiasTick.trading_date == today,
                                  OIBiasTick.minute <= target_min,
                                  OIBiasTick.score.isnot(None))
                          .order_by(OIBiasTick.minute.desc()).first())
            if fallback is None:
                return {"ok": False, "why": "no bias-tape row at or before 09:19"}
            return {"ok": True, "score": float(fallback.score),
                    "minute": int(fallback.minute),
                    "label": getattr(fallback, "label", None),
                    "stale": True}
        return {"ok": False, "why": "waiting for the 09:19 tape row"}
    return {"ok": True, "score": float(row.score), "minute": target_min,
            "label": getattr(row, "label", None), "stale": False}


# ── contract / future symbol resolver ──────────────────────────────────
def _resolve_future_symbol(broker, index: str, today: date) -> dict:
    """Current-month futures contract for the index. Same pattern as
    oi_autotrade.contracts.chain() but filtered to FUT instrument type."""
    if broker is None:
        return {"ok": False, "why": "no broker session — login first"}
    cfg = IX.get(index)
    rows = []
    try:
        for i in broker.get_instruments(cfg["exch"]) or []:
            if i.get("name") != cfg["key"]:
                continue
            if i.get("instrument_type") != "FUT":
                continue
            from datetime import datetime as _dt
            exp = i.get("expiry")
            if hasattr(exp, "date"):
                exp = exp.date()
            elif isinstance(exp, str) and exp:
                try:
                    exp = _dt.fromisoformat(exp[:10]).date()
                except ValueError:
                    continue
            if not exp or exp < today:
                continue
            rows.append({"tradingsymbol": i["tradingsymbol"],
                         "instrument_token": int(i["instrument_token"]),
                         "expiry": exp,
                         "lot_size": int(i.get("lot_size") or 0),
                         "exchange": cfg["exch"]})
    except Exception as exc:
        return {"ok": False, "why": f"instrument fetch failed: {exc}"}
    if not rows:
        return {"ok": False, "why": f"no {index} futures listed"}
    rows.sort(key=lambda r: r["expiry"])
    rec = rows[0]
    if rec["lot_size"] <= 0:
        return {"ok": False, "why": f"{rec['tradingsymbol']} missing lot_size"}
    return {"ok": True, **rec, "dte": (rec["expiry"] - today).days}


def _resolve_option(broker, index: str, side: str, spot_px: float,
                    expiry_kind: str, itm_points: int,
                    today: date) -> dict:
    from research.oi_autotrade import contracts as CT
    return CT.resolve(broker, index, side, spot_px,
                      expiry_kind=expiry_kind,
                      itm_points=itm_points, today=today)


# ── session upsert ─────────────────────────────────────────────────────
def _upsert_session(db, user_id: int, index: str, today: date):
    from research.gap_score_orb.models import GsoSession
    row = (db.query(GsoSession)
             .filter(GsoSession.user_id == user_id,
                     GsoSession.index_key == index,
                     GsoSession.trading_date == today).first())
    if row is None:
        row = GsoSession(user_id=user_id, index_key=index, trading_date=today,
                         state="WAIT_FOR_SESSION", events=[])
        db.add(row); db.flush()
        _ev(row, "SESSION_CREATED")
    return row


def _active_trade(db, user_id: int, index: str, today: date):
    from research.gap_score_orb.models import GsoTrade
    return (db.query(GsoTrade)
              .filter(GsoTrade.user_id == user_id,
                      GsoTrade.index_key == index,
                      GsoTrade.trading_date == today,
                      GsoTrade.state.in_(("PENDING_ENTRY", "OPEN", "SQUARE_OFF_PENDING")))
              .first())


# ── broker ops ─────────────────────────────────────────────────────────
def _place_market_buy(broker, trade, mode: str) -> dict:
    """Idempotent: trade.entry_order_tag is set BEFORE this call; if the
    order is already visible under that tag we adopt it instead of placing
    a second one. Paper mode skips the broker entirely."""
    if mode == "paper":
        return {"ok": True, "order_id": f"PAPER-ENT-{trade.id}", "paper": True}
    if broker is None:
        return {"ok": False, "why": "no broker session"}
    # 1) check existing orders for our tag
    try:
        for o in (broker.get_orders() or []):
            if (o or {}).get("tag") == trade.entry_order_tag:
                return {"ok": True, "order_id": str(o.get("order_id")), "adopted": True}
    except Exception as exc:
        logger.debug("get_orders failed: %s", exc)
    # 2) place a fresh order
    try:
        from core.broker import Exchange, OrderRequest, OrderSide, OrderType, ProductType
        req = OrderRequest(
            tradingsymbol=trade.tradingsymbol,
            exchange=Exchange.BFO if str(trade.exchange).upper() == "BFO" else Exchange.NFO,
            side=OrderSide.BUY,
            quantity=int(trade.qty),
            order_type=OrderType.MARKET,
            product=ProductType.NRML,
            tag=trade.entry_order_tag,
        )
        res = broker.place_order(req)
        oid = getattr(res, "order_id", None) or (res or {}).get("order_id")
        if not oid:
            return {"ok": False, "why": "broker returned no order id"}
        return {"ok": True, "order_id": str(oid)}
    except Exception as exc:
        return {"ok": False, "why": f"place_order failed: {exc}"}


def _place_market_sell(broker, trade, qty: int, mode: str) -> dict:
    if mode == "paper":
        return {"ok": True, "order_id": f"PAPER-EXT-{trade.id}", "paper": True}
    if broker is None:
        return {"ok": False, "why": "no broker session"}
    try:
        for o in (broker.get_orders() or []):
            if (o or {}).get("tag") == trade.exit_order_tag:
                return {"ok": True, "order_id": str(o.get("order_id")), "adopted": True}
    except Exception as exc:
        logger.debug("get_orders failed: %s", exc)
    try:
        from core.broker import Exchange, OrderRequest, OrderSide, OrderType, ProductType
        req = OrderRequest(
            tradingsymbol=trade.tradingsymbol,
            exchange=Exchange.BFO if str(trade.exchange).upper() == "BFO" else Exchange.NFO,
            side=OrderSide.SELL,
            quantity=int(qty),
            order_type=OrderType.MARKET,
            product=ProductType.NRML,
            tag=trade.exit_order_tag,
        )
        res = broker.place_order(req)
        oid = getattr(res, "order_id", None) or (res or {}).get("order_id")
        if not oid:
            return {"ok": False, "why": "broker returned no order id"}
        return {"ok": True, "order_id": str(oid)}
    except Exception as exc:
        return {"ok": False, "why": f"place_order failed: {exc}"}


def _lookup_fill(broker, order_id: Optional[str]) -> Optional[dict]:
    if not order_id or order_id.startswith("PAPER-"):
        return None
    if broker is None:
        return None
    try:
        for o in (broker.get_orders() or []):
            if str((o or {}).get("order_id")) == str(order_id):
                return o
    except Exception as exc:
        logger.debug("get_orders failed: %s", exc)
    return None


def _current_leg_price(broker, trade) -> Optional[float]:
    """Live premium / futures price for the OPEN trade's leg. Used by
    SL / TGT checks. Returns None if broker is unavailable."""
    if broker is None or not trade.tradingsymbol:
        return None
    try:
        key = f"{trade.exchange}:{trade.tradingsymbol}"
        q = (broker.get_quote([key]) or {}).get(key) or {}
        px = float(q.get("last_price") or 0)
        return px if px > 0 else None
    except Exception:
        return None


def _held_qty(broker, symbol: str) -> Optional[int]:
    if broker is None:
        return None
    try:
        total = 0
        for p in broker.get_positions("net") or []:
            sym = getattr(p, "tradingsymbol", None) or (p or {}).get("tradingsymbol")
            q = getattr(p, "quantity", None)
            if q is None and isinstance(p, dict):
                q = p.get("quantity")
            if sym == symbol:
                total += int(q or 0)
        return total
    except Exception as exc:
        logger.debug("get_positions failed: %s", exc)
        return None


# ── the engine ─────────────────────────────────────────────────────────
class Engine:
    def tick(self, db, user_id: int, broker) -> dict:
        """One scheduler pass. Returns a per-index status dict for the UI."""
        now = IX.now_ist()
        cfg = CFG.load(db, user_id)
        lock = _lock_for(user_id)
        if not lock.acquire(blocking=False):
            return {"skipped": "busy"}
        try:
            every = FAST_EVERY_S
            if _time.time() - _last_tick.get(user_id, 0) < every:
                return _status.get(user_id, {"skipped": "too soon"})
            _last_tick[user_id] = _time.time()

            today = now.date()

            # Reap stale trades first — any OPEN / PENDING / SQUARE_OFF_PENDING
            # row whose trading_date is older than today. Those are the ones that
            # slipped past the EOD squareoff on their own day (usually because of
            # the earlier place_order kwargs bug) and are now orphaned from the
            # per-day session loop below. Running this on weekends too so the
            # Monday open isn't greeted by Friday leftovers.
            try:
                self._reap_stale_trades(db, user_id, broker, today, now)
            except Exception:
                logger.exception("gso: reap stale trades failed for user %s", user_id)
                try:
                    db.rollback()
                except Exception:
                    pass

            if now.weekday() >= 5:
                _status[user_id] = {"at": now.strftime("%H:%M:%S"),
                                    "indices": {}, "note": "weekend — no session"}
                return _status[user_id]

            per_index = {}
            for index in CFG.INDICES:
                ix = cfg["indices"][index]
                try:
                    per_index[index] = self._tick_one(db, user_id, broker, cfg, ix,
                                                     index, today, now)
                except Exception as exc:
                    logger.exception("gso tick failed for user %s %s", user_id, index)
                    try:
                        db.rollback()
                    except Exception:
                        pass
                    per_index[index] = {"error": str(exc)[:300]}
            _status[user_id] = {"at": now.strftime("%H:%M:%S"),
                                "indices": per_index}
            return _status[user_id]
        finally:
            lock.release()

    # ── per-index per-tick ────────────────────────────────────────────
    def _tick_one(self, db, user_id, broker, cfg, ix, index, today, now) -> dict:
        from research.gap_score_orb.models import GsoSession
        now_min = now.hour * 60 + now.minute

        row = _upsert_session(db, user_id, index, today)
        trade = _active_trade(db, user_id, index, today)

        # Auto-recovery: a session that hit INVALID_DATA / INVALID_OPENING_RANGE
        # / INVALID_SCORE earlier in the day used to be terminal — if the first
        # tick ran before market_store had today's bars, the day was lost even
        # when the broker fallback became available 2 minutes later.
        # Now, if we're still inside the entry window AND there's no filled
        # trade on this session, reset back to WAIT_FOR_SESSION so the next
        # tick re-tries the data source chain. Only legitimately terminal
        # outcomes (CLOSED / SKIP_* / NO_BREAKOUT / ENTRY_FAILED / EXIT_EXCEPTION)
        # remain final.
        TRANSIENT_INVALID = ("INVALID_DATA", "INVALID_OPENING_RANGE", "INVALID_SCORE")
        if (row.state in TRANSIENT_INVALID
                and trade is None
                and now_min <= int(cfg["entry_cutoff_min"])):
            _ev(row, "AUTO_RETRY_INVALID", from_state=row.state)
            row.state = "WAIT_FOR_SESSION"
            row.outcome = None
            row.note = None

        # Any time the session is already terminal, keep returning the summary.
        if row.state in ("CLOSED", "NO_BREAKOUT", "SKIP_FLAT_GAP",
                         "SKIP_NEUTRAL_SCORE", "INVALID_DATA",
                         "INVALID_OPENING_RANGE", "INVALID_SCORE",
                         "ENTRY_FAILED", "EXIT_EXCEPTION"):
            db.commit()
            return self._summary(row, trade)

        # Always drive forward position management (even with desk off).
        if trade is not None and trade.state in ("PENDING_ENTRY", "OPEN", "SQUARE_OFF_PENDING"):
            self._manage_trade(db, broker, cfg, row, trade, now, now_min)
            db.commit()
            return self._summary(row, trade)

        # Index-disabled → mark the session so the UI can show it, no entries.
        if not ix.get("enabled"):
            if row.state == "WAIT_FOR_SESSION":
                row.state = "SKIP_FLAT_GAP"   # soft skip — using the same terminal
                row.outcome = "SKIP_FLAT_GAP"
                row.note = "index disabled by user config"
                _ev(row, "INDEX_DISABLED")
            db.commit()
            return self._summary(row, None)

        # Desk-off → stay in WAIT_FOR_SESSION, no new entries.
        if not cfg.get("running"):
            db.commit()
            return self._summary(row, None, extra={"note": "desk off"})

        # ── state transitions ──
        state = row.state
        if state == "WAIT_FOR_SESSION":
            # Load prev close + today's 09:15 open from market_store.
            if now_min < 9 * 60 + 15:
                db.commit()
                return self._summary(row, None, extra={"note": "pre-market"})
            prev = _prev_session_close(index, today, broker=broker)
            if prev is None:
                # Don't go terminal — the yesterday close may show up when
                # market_store's EOD snapshot completes. Keep retrying.
                if now_min <= int(cfg["entry_cutoff_min"]):
                    note = ("waiting on previous session's close — "
                            "market_store not synced yet. Will retry.")
                    _ev(row, "PREV_CLOSE_WAIT", why=note)
                    row.note = note
                    db.commit()
                    return self._summary(row, None, extra={"note": note})
                row.state = "INVALID_DATA"; row.outcome = "INVALID_DATA"
                row.note = "previous session close unavailable (past entry cutoff)"
                _ev(row, "INVALID_DATA", why="prev_close missing at cutoff")
                db.commit(); return self._summary(row, None)
            # today's open — 09:15 bar
            if now_min < 9 * 60 + 16:
                db.commit()
                return self._summary(row, None, extra={"note": "waiting for 09:15 bar"})
            row.prev_close = prev
            row.state = "BUILD_OPENING_RANGE"
            _ev(row, "PREV_CLOSE", prev_close=prev)
            db.commit()

        if row.state == "BUILD_OPENING_RANGE":
            # Need 5 bars 09:15..09:19 all present.
            if now_min < 9 * 60 + 20:
                db.commit()
                return self._summary(row, None, extra={"note": "building OR window"})
            bars = _opening_bars(index, today, broker=broker,
                                 allow_broker_fallback=bool(cfg.get("allow_live_bar_fallback", True)))
            if bars is None or len(bars) != 5:
                # Don't go terminal on the first miss — retry until the entry
                # cutoff. market_store often syncs with a 1-2 minute lag; the
                # broker fallback also needs an active Zerodha session. If
                # we're still inside the entry window, keep waiting.
                if now_min <= int(cfg["entry_cutoff_min"]):
                    note = ("waiting for 09:15..09:19 bars — "
                            "market_store hasn't synced yet"
                            + (" and broker fallback returned nothing"
                               if broker is not None else "")
                            + "; will retry on next tick.")
                    _ev(row, "OR_WAIT", why=note)
                    row.note = note
                    db.commit()
                    return self._summary(row, None, extra={"note": note})
                # Past the cutoff and still no OR → now it's genuinely invalid.
                row.state = "INVALID_OPENING_RANGE"; row.outcome = "INVALID_OPENING_RANGE"
                row.note = ("incomplete 09:15..09:19 bars at entry cutoff — "
                            "no breakout can be computed for today.")
                _ev(row, "INVALID_OPENING_RANGE")
                db.commit(); return self._summary(row, None)
            row.opening_bars = bars
            row.orh = max(b["high"] for b in bars)
            row.orl = min(b["low"] for b in bars)
            row.today_open = bars[0]["open"]
            row.gap_points = round(row.today_open - row.prev_close, 2) if row.prev_close else None
            if row.gap_points is None:
                row.gap_regime = None
            elif row.gap_points > 0:
                row.gap_regime = "GAP_UP"
            elif row.gap_points < 0:
                row.gap_regime = "GAP_DOWN"
            else:
                row.gap_regime = "FLAT"
            _ev(row, "ORB_BUILT", orh=row.orh, orl=row.orl,
                gap_points=row.gap_points, gap_regime=row.gap_regime)
            row.state = "CLASSIFY"
            db.commit()

        if row.state == "CLASSIFY":
            # flat-gap policy
            if row.gap_regime == "FLAT" and ix["flat_gap_policy"] == "skip":
                row.state = "SKIP_FLAT_GAP"; row.outcome = "SKIP_FLAT_GAP"
                row.note = "flat gap — skipped per policy"
                _ev(row, "SKIP_FLAT_GAP"); db.commit()
                return self._summary(row, None)
            score = _score_at_919(db, index, today,
                                  int(cfg.get("score_max_age_min", 3)), now_min)
            if not score["ok"]:
                # not yet — keep waiting
                db.commit()
                return self._summary(row, None, extra={"note": score.get("why")})
            row.score_minute = int(score["minute"])
            row.score_close = float(score["score"])
            if row.score_close > 0:
                row.score_regime = "POSITIVE"
                row.direction = "CE"
            elif row.score_close < 0:
                row.score_regime = "NEGATIVE"
                row.direction = "PE"
            else:
                row.score_regime = "NEUTRAL"
                row.state = "SKIP_NEUTRAL_SCORE"; row.outcome = "SKIP_NEUTRAL_SCORE"
                row.note = "09:19 score is exactly zero"
                _ev(row, "SKIP_NEUTRAL_SCORE"); db.commit()
                return self._summary(row, None)
            # Direction toggles — skip if the matched side is disabled.
            if row.direction == "CE" and not ix.get("long_enabled", True):
                row.state = "SKIP_FLAT_GAP"; row.outcome = "SKIP_FLAT_GAP"
                row.note = "LONG disabled in config — score was positive but side off"
                _ev(row, "SKIP_DIRECTION_DISABLED", direction="CE"); db.commit()
                return self._summary(row, None)
            if row.direction == "PE" and not ix.get("short_enabled", True):
                row.state = "SKIP_FLAT_GAP"; row.outcome = "SKIP_FLAT_GAP"
                row.note = "SHORT disabled in config — score was negative but side off"
                _ev(row, "SKIP_DIRECTION_DISABLED", direction="PE"); db.commit()
                return self._summary(row, None)
            _ev(row, "CLASSIFIED", regime=row.score_regime, direction=row.direction,
                score=row.score_close)
            row.state = "WAIT_FOR_BREAKOUT"
            db.commit()

        if row.state == "WAIT_FOR_BREAKOUT":
            # entry cutoff
            if now_min > int(cfg["entry_cutoff_min"]):
                row.state = "NO_BREAKOUT"; row.outcome = "NO_BREAKOUT"
                row.note = (f"no spot {'>' if row.direction == 'CE' else '<'} "
                            f"{'ORH' if row.direction == 'CE' else 'ORL'} by "
                            f"{_hhmm(int(cfg['entry_cutoff_min']))}")
                _ev(row, "NO_BREAKOUT"); db.commit()
                return self._summary(row, None)
            # entry window gate
            if now_min < int(cfg["entry_start_min"]):
                db.commit()
                return self._summary(row, None, extra={"note": "before entry window"})
            spot = _spot_now(broker, index)
            if spot is None:
                db.commit()
                return self._summary(row, None, extra={"note": "live spot unavailable"})
            # strict comparison per spec §6
            triggered = (spot > row.orh) if row.direction == "CE" else (spot < row.orl)
            if not triggered:
                db.commit()
                return self._summary(row, None, extra={
                    "note": (f"spot {spot:.2f} inside OR "
                             f"[{row.orl:.2f}..{row.orh:.2f}]")})
            # We have a trigger — open ENTRY_PENDING trade row and fire.
            row.breakout_minute = now_min
            row.breakout_spot = spot
            _ev(row, "BREAKOUT", spot=spot, direction=row.direction)
            self._open_entry(db, broker, cfg, ix, row, index, today, now)
            db.commit()
            trade = _active_trade(db, user_id, index, today)
            return self._summary(row, trade)

        db.commit()
        return self._summary(row, trade)

    # ── entry ────────────────────────────────────────────────────────
    def _open_entry(self, db, broker, cfg, ix, session, index, today, now):
        from research.gap_score_orb.models import GsoTrade
        # Resolve the contract first so we know qty.
        if ix["product"] == "option":
            res = _resolve_option(broker, index, session.direction,
                                  session.breakout_spot,
                                  expiry_kind=ix.get("expiry_kind", "weekly"),
                                  itm_points=int(ix.get("itm_points", 0)),
                                  today=today)
            if not res.get("ok"):
                session.state = "ENTRY_FAILED"; session.outcome = "ENTRY_FAILED"
                session.note = res.get("why") or "option resolve failed"
                _ev(session, "ENTRY_FAILED", why=session.note); return
            tradingsymbol = res["tradingsymbol"]
            exchange = res["exchange"]
            strike = float(res["strike"])
            expiry = res["expiry"].isoformat() if hasattr(res["expiry"], "isoformat") else str(res["expiry"])
            lot_size = int(res["lot_size"])
        else:
            res = _resolve_future_symbol(broker, index, today)
            if not res.get("ok"):
                session.state = "ENTRY_FAILED"; session.outcome = "ENTRY_FAILED"
                session.note = res.get("why") or "future resolve failed"
                _ev(session, "ENTRY_FAILED", why=session.note); return
            tradingsymbol = res["tradingsymbol"]
            exchange = res["exchange"]
            strike = None
            expiry = res["expiry"].isoformat()
            lot_size = int(res["lot_size"])

        lots = max(1, int(ix.get("lots", 1)))
        qty = lots * lot_size

        allowed, why = _live_allowed(session.user_id, cfg)
        mode = "live" if (ix.get("mode") == "live" and allowed) else "paper"
        if ix.get("mode") == "live" and not allowed:
            _ev(session, "LIVE_DOWNGRADED_TO_PAPER", why=why)

        tag = f"GSO-{session.user_id}-{session.id}-{uuid.uuid4().hex[:6]}"[:28]
        trade = GsoTrade(
            session_id=session.id, user_id=session.user_id,
            index_key=index, trading_date=today,
            mode=mode, product=ix["product"],
            direction=session.direction, state="PENDING_ENTRY",
            gap_regime=session.gap_regime, score_close=session.score_close,
            orh=session.orh, orl=session.orl,
            breakout_spot=session.breakout_spot,
            breakout_minute=session.breakout_minute,
            exchange=exchange, tradingsymbol=tradingsymbol,
            strike=strike, expiry=expiry,
            lot_size=lot_size, lots=lots, qty=qty,
            entry_order_tag=tag, events=[],
            config_snapshot={"ix": ix, "entry_cutoff_min": cfg["entry_cutoff_min"],
                             "squareoff_min": cfg["squareoff_min"]},
        )
        db.add(trade); db.flush()
        _ev(trade, "PENDING_ENTRY", symbol=tradingsymbol, qty=qty, mode=mode)

        # Now fire. PENDING_ENTRY is already committed via db.flush — a crash
        # here is recovered by tag lookup on the next tick.
        result = _place_market_buy(broker, trade, mode)
        if not result.get("ok"):
            trade.state = "ENTRY_FAILED"
            trade.entry_status = "FAILED"
            session.state = "ENTRY_FAILED"; session.outcome = "ENTRY_FAILED"
            session.note = result.get("why") or "entry failed"
            _ev(trade, "ENTRY_FAILED", why=result.get("why"))
            _ev(session, "ENTRY_FAILED", why=session.note)
            return
        trade.entry_order_id = result.get("order_id")
        _ev(trade, "ORDER_PLACED", order_id=trade.entry_order_id,
            adopted=result.get("adopted"), paper=result.get("paper"))

        if mode != "paper" and not result.get("adopted"):
            try:
                from core import notify as _NOTIFY
                _NOTIFY.notify_strategy_order(
                    "gap_score_orb",
                    (f"🚀 <b>Gap+Score+ORB · {trade.index_key} {trade.side}</b>\n"
                     f"BUY {tradingsymbol} · qty {qty}\n"
                     f"Order {trade.entry_order_id} · tag {trade.entry_order_tag}\n"
                     f"Trade #{trade.id}"),
                )
            except Exception:
                pass

        if mode == "paper":
            # Paper fill right now at best-effort premium / future price.
            fill = self._paper_entry_fill(broker, trade)
            trade.entry_fill_price = fill
            trade.entry_spot = session.breakout_spot
            trade.entry_status = "FILLED"
            trade.entry_at = now
            trade.state = "OPEN"
            session.state = "POSITION_OPEN"
            _ev(trade, "FILLED", price=fill, paper=True)
            _ev(session, "POSITION_OPEN", trade_id=trade.id)
        else:
            session.state = "ENTRY_PENDING"

    def _paper_entry_fill(self, broker, trade) -> float:
        """Best-effort premium / futures price for paper mode. Live quote
        if the broker is available; else the breakout spot itself (for
        futures) or an educated fallback near 0 for options."""
        if broker is not None:
            try:
                key = f"{trade.exchange}:{trade.tradingsymbol}"
                q = (broker.get_quote([key]) or {}).get(key) or {}
                ltp = float(q.get("last_price") or 0.0)
                if ltp > 0:
                    return round(ltp, 2)
            except Exception:
                pass
        # Fallback: futures tracks spot almost exactly; options need a
        # placeholder. A zero would corrupt P&L, so we use 1.0 and the
        # UI flags the row as "no premium data".
        if trade.product == "future":
            return round(float(trade.breakout_spot or 0.0), 2)
        return 1.0

    # ── manage open trade ────────────────────────────────────────────
    def _manage_trade(self, db, broker, cfg, session, trade, now, now_min):
        """Drive PENDING_ENTRY → OPEN → SQUARE_OFF → CLOSED."""
        # ENTRY_PENDING: watch for live fill confirmation.
        if trade.state == "PENDING_ENTRY":
            o = _lookup_fill(broker, trade.entry_order_id)
            if o is None:
                # Paper-only paths: already OPEN'd synchronously above. If
                # we're here in paper, something's off.
                return
            status = str((o or {}).get("status") or "").upper()
            filled_qty = int((o or {}).get("filled_quantity") or 0)
            avg = (o or {}).get("average_price")
            if status == "COMPLETE" and filled_qty > 0:
                trade.entry_fill_price = float(avg or 0) or trade.entry_fill_price
                trade.entry_spot = _spot_now(broker, trade.index_key) or trade.breakout_spot
                trade.entry_status = "COMPLETE"
                trade.entry_at = now
                trade.state = "OPEN"
                session.state = "POSITION_OPEN"
                _ev(trade, "FILLED", price=trade.entry_fill_price)
                _ev(session, "POSITION_OPEN", trade_id=trade.id)
            elif status in ("REJECTED", "CANCELLED"):
                trade.entry_status = status
                trade.state = "ENTRY_FAILED"
                session.state = "ENTRY_FAILED"; session.outcome = "ENTRY_FAILED"
                _ev(trade, "ORDER_REJECTED", status=status)
                _ev(session, "ENTRY_FAILED", why=status)
            return

        # OPEN: check SL/TGT/max-hold first, then EOD square-off.
        if trade.state == "OPEN":
            ix_cfg = (trade.config_snapshot or {}).get("ix") or {}
            reason = self._check_exit_conditions(broker, trade, ix_cfg, now, now_min, cfg)
            if reason:
                self._fire_squareoff(db, broker, trade, now, reason=reason)
            elif now_min >= int(cfg["squareoff_min"]):
                self._fire_squareoff(db, broker, trade, now, reason="EOD")
            return

        # SQUARE_OFF_PENDING: confirm exit fill and close.
        if trade.state == "SQUARE_OFF_PENDING":
            if trade.mode == "paper":
                # paper already settled in _fire_squareoff
                return
            o = _lookup_fill(broker, trade.exit_order_id)
            if o is None:
                return
            status = str((o or {}).get("status") or "").upper()
            filled = int((o or {}).get("filled_quantity") or 0)
            avg = (o or {}).get("average_price")
            if status == "COMPLETE" and filled > 0:
                trade.exit_fill_price = float(avg or 0) or trade.exit_fill_price
                trade.exit_spot = _spot_now(broker, trade.index_key) or trade.exit_spot
                trade.exit_at = now
                trade.exit_status = "COMPLETE"
                self._finalize_pnl(trade)
                trade.state = "CLOSED"
                session.state = "CLOSED"; session.outcome = "TRADED_CLOSED"
                _ev(trade, "CLOSED", pnl=trade.net_pnl_inr)
                _ev(session, "CLOSED")
            elif status in ("REJECTED", "CANCELLED"):
                trade.exit_status = status
                session.state = "EXIT_EXCEPTION"; session.outcome = "EXIT_EXCEPTION"
                trade.state = "OPEN"
                _ev(trade, "EXIT_REJECTED", status=status)
                _ev(session, "EXIT_EXCEPTION")

    def _check_exit_conditions(self, broker, trade, ix_cfg: dict,
                               now, now_min: int, cfg: dict) -> Optional[str]:
        """Return an exit reason string if SL / TGT / max-hold triggered,
        else None. Units are PREMIUM points or PREMIUM % (not index).
        Only runs when trade.state == 'OPEN' and prices are available."""
        entry = trade.entry_fill_price
        if entry is None or entry <= 0:
            return None
        # max hold
        max_hold = int(ix_cfg.get("max_hold_min") or 0)
        if max_hold > 0 and trade.entry_at is not None:
            held_min = int((now - trade.entry_at).total_seconds() // 60)
            if held_min >= max_hold:
                return "MAX_HOLD"
        # Current premium — paper uses last LTP, live same
        cur = _current_leg_price(broker, trade)
        if cur is None:
            return None
        trade.exit_fill_price = cur         # cache so UI shows a live mark
        sl = ix_cfg.get("stop_loss") or {}
        tg = ix_cfg.get("target") or {}
        # For a BOUGHT option (long CE or long PE), loss = exit < entry,
        # gain = exit > entry. Futures long/short we treat same shape as
        # long option because the leg is always entered at entry price.
        if sl.get("enabled"):
            thresh = self._risk_threshold(entry, sl, is_stop=True)
            if thresh is not None and cur <= thresh:
                return "SL"
        if tg.get("enabled"):
            thresh = self._risk_threshold(entry, tg, is_stop=False)
            if thresh is not None and cur >= thresh:
                return "TGT"
        return None

    @staticmethod
    def _risk_threshold(entry: float, risk: dict,
                        is_stop: bool) -> Optional[float]:
        try:
            v = float(risk.get("value") or 0)
            if v <= 0:
                return None
            unit = str(risk.get("unit") or "premium_pct")
            if unit == "premium_pct":
                delta = entry * (v / 100.0)
            else:  # premium_pts
                delta = v
            return round(entry - delta, 2) if is_stop else round(entry + delta, 2)
        except Exception:
            return None

    def _fire_squareoff(self, db, broker, trade, now, reason: str):
        """Fire the SELL for the full remaining qty. Hold-gated for live."""
        tag = f"GSX-{trade.id}-{uuid.uuid4().hex[:6]}"[:28]
        trade.exit_order_tag = tag
        qty = int(trade.qty)
        if trade.mode == "live":
            held = _held_qty(broker, trade.tradingsymbol)
            if held is not None:
                qty = max(0, min(qty, held))
            if qty <= 0:
                # Nothing held — treat as externally closed.
                trade.exit_fill_price = trade.exit_fill_price or trade.entry_fill_price
                trade.exit_spot = _spot_now(broker, trade.index_key) or trade.entry_spot
                trade.exit_at = now
                trade.exit_status = "NO_HOLD"
                trade.exit_reason = reason
                self._finalize_pnl(trade)
                trade.state = "CLOSED"
                _ev(trade, "EXIT_NO_HOLD", reason=reason)
                return
        result = _place_market_sell(broker, trade, qty, trade.mode)
        if not result.get("ok"):
            _ev(trade, "EXIT_FAILED", why=result.get("why"))
            return
        trade.exit_order_id = result.get("order_id")
        trade.exit_reason = reason
        if trade.mode == "paper":
            # Paper settlement — use live quote if possible, else keep entry.
            px = trade.entry_fill_price
            if broker is not None:
                try:
                    key = f"{trade.exchange}:{trade.tradingsymbol}"
                    q = (broker.get_quote([key]) or {}).get(key) or {}
                    ltp = float(q.get("last_price") or 0.0)
                    if ltp > 0:
                        px = ltp
                except Exception:
                    pass
            trade.exit_fill_price = round(float(px or 0), 2)
            trade.exit_spot = _spot_now(broker, trade.index_key) or trade.breakout_spot
            trade.exit_at = now
            trade.exit_status = "COMPLETE"
            self._finalize_pnl(trade)
            trade.state = "CLOSED"
            # Flip the session row too.
            from research.gap_score_orb.models import GsoSession
            session = db.query(GsoSession).filter(GsoSession.id == trade.session_id).first()
            if session is not None:
                session.state = "CLOSED"; session.outcome = "TRADED_CLOSED"
                _ev(session, "CLOSED")
            _ev(trade, "CLOSED", pnl=trade.net_pnl_inr, reason=reason, paper=True)
        else:
            trade.state = "SQUARE_OFF_PENDING"
            from research.gap_score_orb.models import GsoSession
            session = db.query(GsoSession).filter(GsoSession.id == trade.session_id).first()
            if session is not None:
                session.state = "SQUARE_OFF_PENDING"
            _ev(trade, "EXIT_PLACED", order_id=trade.exit_order_id, reason=reason)
            if not result.get("adopted"):
                try:
                    from core import notify as _NOTIFY
                    _entry_px = (f"₹{float(trade.entry_fill_price):.2f}"
                                 if trade.entry_fill_price is not None else "—")
                    _NOTIFY.notify_strategy_order(
                        "gap_score_orb",
                        (f"🏁 <b>Gap+Score+ORB · {trade.index_key} {trade.side} exit</b>\n"
                         f"SELL {trade.tradingsymbol} · qty {qty}\n"
                         f"Entry {_entry_px}\n"
                         f"Reason {reason} · order {trade.exit_order_id} · Trade #{trade.id}"),
                    )
                except Exception:
                    pass

    def _finalize_pnl(self, trade):
        """Compute both planes: spot audit + leg rupees.

        Charges come from the trade's frozen config_snapshot so costs saved
        at entry stick with the row even if the user changes config later."""
        dir_sign = 1 if trade.direction == "CE" else -1
        if trade.exit_spot is not None and trade.entry_spot is not None:
            trade.gross_spot_points = round((trade.exit_spot - trade.entry_spot) * dir_sign, 2)
        if trade.exit_fill_price is not None and trade.entry_fill_price is not None:
            trade.gross_leg_pts = round(trade.exit_fill_price - trade.entry_fill_price, 2)
            trade.gross_pnl_inr = round(trade.gross_leg_pts * (trade.qty or 0), 2)
            ix_snap = (trade.config_snapshot or {}).get("ix") or {}
            cost = float(ix_snap.get("cost_per_unit_inr", 1.5))
            slip = float(ix_snap.get("slippage_inr", 0.0))
            trade.charges_inr = round((cost + slip) * float(trade.qty or 0), 2)
            trade.net_pnl_inr = round(trade.gross_pnl_inr - trade.charges_inr, 2)
            if trade.net_pnl_inr > 0:
                trade.result = "WIN"
            elif trade.net_pnl_inr < 0:
                trade.result = "LOSS"
            else:
                trade.result = "BREAKEVEN"

    # ── manual ops ──────────────────────────────────────────────────
    def reset_invalid_session(self, db, user_id: int, broker, index: str) -> dict:
        """Manually reset TODAY's session for one index from INVALID_* back to
        WAIT_FOR_SESSION so the next tick retries the data-source chain.

        Does nothing if the session isn't in an INVALID state, or if a trade
        is already open on it. Then runs one tick synchronously so the UI
        reflects the new state immediately."""
        from research.gap_score_orb.models import GsoSession
        today = IX.now_ist().date()
        row = (db.query(GsoSession)
                 .filter(GsoSession.user_id == user_id,
                         GsoSession.index_key == index.upper(),
                         GsoSession.trading_date == today).first())
        if row is None:
            return {"ok": False, "why": "no session for today yet"}
        if row.state not in ("INVALID_DATA", "INVALID_OPENING_RANGE", "INVALID_SCORE"):
            return {"ok": False, "why": f"session is {row.state}, nothing to reset"}
        trade = _active_trade(db, user_id, index.upper(), today)
        if trade is not None:
            return {"ok": False, "why": f"an active trade exists ({trade.state}) — refusing to reset"}
        _ev(row, "MANUAL_RESET", from_state=row.state)
        row.state = "WAIT_FOR_SESSION"
        row.outcome = None
        row.note = "manually reset — retrying data-source chain"
        db.commit()
        # run one tick so the reset takes effect right away
        self.tick(db, user_id, broker)
        return {"ok": True, "state": row.state}

    def manual_squareoff(self, db, user_id: int, broker, trade_id: int) -> dict:
        from research.gap_score_orb.models import GsoTrade, GsoSession
        trade = (db.query(GsoTrade)
                   .filter(GsoTrade.id == trade_id,
                           GsoTrade.user_id == user_id).first())
        if trade is None:
            return {"ok": False, "why": "trade not found"}
        if trade.state not in ("OPEN", "SQUARE_OFF_PENDING", "PENDING_ENTRY"):
            return {"ok": False, "why": f"trade is {trade.state}, cannot square off"}
        now = IX.now_ist()
        # SQUARE_OFF_PENDING: the first sell already went in but never settled.
        # Force-close at the best-effort price instead of placing a second sell
        # (that would risk a double-exit and short position).
        if trade.state == "SQUARE_OFF_PENDING":
            if trade.mode == "live" and broker is not None:
                held = _held_qty(broker, trade.tradingsymbol)
                if held is not None and held > 0:
                    # Still held — the first sell truly didn't land. Try once more.
                    self._fire_squareoff(db, broker, trade, now, reason="MANUAL_RETRY")
                    db.commit()
                    return {"ok": True, "state": trade.state,
                            "message": "retry sell placed"}
            self._force_close(db, broker, trade, now, reason="MANUAL_FORCE")
            db.commit()
            return {"ok": True, "state": trade.state,
                    "message": "force-closed at last known price"}
        self._fire_squareoff(db, broker, trade, now, reason="MANUAL")
        db.commit()
        return {"ok": True, "state": trade.state}

    def _force_close(self, db, broker, trade, now, reason: str) -> None:
        """Close an OPEN / SQUARE_OFF_PENDING trade at the best-effort price.
        Used by the stale reaper and by the manual force-close path."""
        from research.gap_score_orb.models import GsoSession
        px = None
        if broker is not None:
            try:
                px = _current_leg_price(broker, trade)
            except Exception:
                px = None
        if px is None or px <= 0:
            px = trade.exit_fill_price or trade.entry_fill_price or 0
        trade.exit_fill_price = round(float(px or 0), 2)
        if broker is not None:
            try:
                sp = _spot_now(broker, trade.index_key)
                if sp is not None:
                    trade.exit_spot = sp
            except Exception:
                pass
        if trade.exit_spot is None:
            trade.exit_spot = trade.entry_spot
        trade.exit_at = now
        trade.exit_status = "RECOVERED"
        trade.exit_reason = trade.exit_reason or reason
        self._finalize_pnl(trade)
        trade.state = "CLOSED"
        session = db.query(GsoSession).filter(GsoSession.id == trade.session_id).first()
        if session is not None and session.state not in ("CLOSED",):
            session.state = "CLOSED"
            session.outcome = "TRADED_CLOSED"
            _ev(session, "CLOSED_FORCED", reason=reason)
        _ev(trade, "CLOSED", reason=reason, pnl=trade.net_pnl_inr, recovered=True)

    def _reap_stale_trades(self, db, user_id: int, broker, today, now) -> list:
        """Force-close any active trade whose trading_date is older than today —
        orphaned rows that slipped past their own-day EOD and are invisible to
        the per-day session loop. Idempotent: once closed they drop out of the
        filter and are never touched again."""
        from research.gap_score_orb.models import GsoTrade
        stale = (db.query(GsoTrade)
                   .filter(GsoTrade.user_id == user_id,
                           GsoTrade.trading_date < today,
                           GsoTrade.state.in_(("PENDING_ENTRY", "OPEN",
                                               "SQUARE_OFF_PENDING")))
                   .all())
        closed = []
        for t in stale:
            try:
                if t.state == "PENDING_ENTRY":
                    t.state = "ENTRY_FAILED"
                    _ev(t, "STALE_ENTRY_FAILED",
                        why="entry never confirmed by day close")
                    closed.append({"id": t.id, "state": "ENTRY_FAILED"})
                    continue
                self._force_close(db, broker, t, now, reason="STALE_EOD")
                closed.append({"id": t.id, "state": "CLOSED"})
            except Exception:
                logger.exception("gso: reap failed for trade %s", t.id)
        if closed:
            db.commit()
            logger.info("gso: reaped %d stale trades for user %s", len(closed), user_id)
        return closed

    def summarize(self, db, user_id: int) -> dict:
        from research.gap_score_orb.models import GsoSession, GsoTrade
        from sqlalchemy import func
        today = IX.now_ist().date()
        sessions = (db.query(GsoSession)
                      .filter(GsoSession.user_id == user_id,
                              GsoSession.trading_date == today).all())
        trades = (db.query(GsoTrade)
                    .filter(GsoTrade.user_id == user_id,
                            GsoTrade.trading_date == today).all())
        return {
            "today": today.isoformat(),
            "sessions": [self._summary(s, None) for s in sessions],
            "trades": [self._trade_summary(t) for t in trades],
        }

    # ── summary payloads ─────────────────────────────────────────────
    def _summary(self, session, trade, extra: Optional[dict] = None) -> dict:
        out = {
            "index": session.index_key,
            "trading_date": session.trading_date.isoformat(),
            "state": session.state,
            "outcome": session.outcome,
            "prev_close": session.prev_close,
            "today_open": session.today_open,
            "gap_points": session.gap_points,
            "gap_regime": session.gap_regime,
            "orh": session.orh,
            "orl": session.orl,
            "score_minute": session.score_minute,
            "score_close": session.score_close,
            "score_regime": session.score_regime,
            "direction": session.direction,
            "breakout_minute": session.breakout_minute,
            "breakout_spot": session.breakout_spot,
            "note": session.note,
            "events_tail": (session.events or [])[-6:],
        }
        if trade is not None:
            out["trade"] = self._trade_summary(trade)
        if extra:
            out.update(extra)
        return out

    def _trade_summary(self, t) -> dict:
        return {
            "id": t.id, "state": t.state, "mode": t.mode, "product": t.product,
            "index": t.index_key, "trading_date": t.trading_date.isoformat(),
            "direction": t.direction, "tradingsymbol": t.tradingsymbol,
            "strike": t.strike, "expiry": t.expiry,
            "lots": t.lots, "lot_size": t.lot_size, "qty": t.qty,
            "entry_fill_price": t.entry_fill_price, "entry_spot": t.entry_spot,
            "entry_at": t.entry_at.isoformat() if t.entry_at else None,
            "exit_fill_price": t.exit_fill_price, "exit_spot": t.exit_spot,
            "exit_at": t.exit_at.isoformat() if t.exit_at else None,
            "exit_reason": t.exit_reason,
            "gross_spot_points": t.gross_spot_points,
            "gross_leg_pts": t.gross_leg_pts,
            "gross_pnl_inr": t.gross_pnl_inr,
            "net_pnl_inr": t.net_pnl_inr,
            "result": t.result,
            "events_tail": (t.events or [])[-6:],
        }


ENGINE = Engine()
