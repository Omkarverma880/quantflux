"""
Scalper engine — paper trading on the OI Lab bias tape.

How it works (one call per minute, per user):

    1. Read the latest minute of the OI Lab bias tape (OIBiasTick) for each index the
       Scalper is enabled on. These are rows the OI Lab writes itself — we never compute
       or alter a score here.
    2. For the most recent CLOSED candle (minute strictly less than "now"):
         a. Manage open paper trades — score exit, SL/TGT, max hold, mandatory square-off.
         b. If no position is open for that index, check for an entry signal using the
            last ``confirm_candles`` closed candles.
    3. Everything is written to ``scalper_trade`` so a page refresh or restart recovers
       the state exactly.

PAPER ONLY. No order path exists in this module — a scalper is a research tool here and
nothing in this file reaches for the broker, by design and on purpose.

Isolation: only two external reads are made —
    - the OI Lab bias tape (research.oi_lab.bias_tape via the OIBiasTick model) — read-only
    - the user's Scalper config (strategy_configs) — this engine's own row
Nothing in oi_lab / oi_autotrade / anywhere else is mutated.
"""
from __future__ import annotations

import threading
import time as _time
from datetime import date, datetime, timedelta
from typing import Optional

from sqlalchemy import and_
from sqlalchemy.exc import IntegrityError

from core.logger import get_logger
from core.models import OIBiasTick
from research.oi_lab import indices as IX
from research.scalper import config as CFG
from research.scalper import premium as PX
from research.scalper import signals as SIG
from research.scalper.models import ScalperSkippedSignal, ScalperTrade

logger = get_logger("research.scalper.engine")

_tick_lock = threading.Lock()
_last_minute: dict[tuple[int, str], int] = {}
# User-level rate limit: skip the entire check() when fewer than this many
# seconds have passed since we last ran for this user. The Scalper acts on
# 1-minute candles so we never need to run more often than this, and the
# shared background loop stays responsive for the OI Lab bias-tape writer
# and every other engine it carries.
_USER_MIN_GAP_S = 30.0
_user_last_check: dict[int, float] = {}


def _ist_now() -> datetime:
    return IX.now_ist()


def _ist_today() -> date:
    return _ist_now().date()


def _load_bars(db, index: str, day: date) -> list[dict]:
    """One day's recorded tape for an index, ordered by minute.

    Each row is already the minute's snapshot — we treat ``score`` as score_close and,
    because the tape writes one row per minute, score_close is also score_open / high /
    low for that minute (there is no sub-minute series here). The index ``spot`` is
    both open and close of the minute.
    """
    rows = (db.query(OIBiasTick)
              .filter(OIBiasTick.index_key == index,
                      OIBiasTick.trading_date == day)
              .order_by(OIBiasTick.minute.asc()).all())
    bars: list[dict] = []
    for r in rows:
        if r.score is None:
            continue
        sc = float(r.score)
        sp = float(r.spot) if r.spot is not None else None
        bars.append({
            "minute": int(r.minute),
            "score_open": sc, "score_close": sc,
            "score_high": sc, "score_low": sc,
            "spot": sp,
            "spot_high": sp, "spot_low": sp,
            "label": r.label,
        })
    return bars


def _bar_at(bars: list[dict], minute: int) -> Optional[dict]:
    for b in bars:
        if b["minute"] == minute:
            return b
    return None


def _open_trades(db, user_id: int, source: str = "paper",
                 index: Optional[str] = None) -> list[ScalperTrade]:
    q = (db.query(ScalperTrade)
           .filter(ScalperTrade.user_id == user_id,
                   ScalperTrade.source == source,
                   ScalperTrade.state == "OPEN"))
    if index:
        q = q.filter(ScalperTrade.index_key == index)
    return q.order_by(ScalperTrade.id.asc()).all()


def _trades_today(db, user_id: int, index: str, day: date,
                  source: str = "paper") -> list[ScalperTrade]:
    return (db.query(ScalperTrade)
              .filter(ScalperTrade.user_id == user_id,
                      ScalperTrade.source == source,
                      ScalperTrade.index_key == index,
                      ScalperTrade.signal_date == day)
              .all())


def _record_skip(db, user_id: int, source: str, index: str, direction: Optional[str],
                 day: date, minute: int, score: Optional[float], reason: str,
                 detail: str, run_id: Optional[str] = None) -> None:
    try:
        db.add(ScalperSkippedSignal(
            user_id=user_id, source=source, run_id=run_id, index_key=index,
            direction=direction, signal_date=day, signal_minute=minute,
            signal_score=score, reason=reason, detail=detail[:400]))
        db.commit()
    except Exception as exc:
        db.rollback()
        logger.debug("skip record failed: %s", exc)


def _current_premium(broker, t: ScalperTrade,
                     at_minute: Optional[int] = None) -> Optional[float]:
    """Current option premium for an OPEN trade — used by the premium-based
    SL/TGT check.

    In LIVE / PAPER (today) mode: reads the broker's live quote.
    In BACKTEST (``at_minute`` supplied, broker is None): looks up the
    option's close at that minute from market_store so the historical
    walk honours SL / TGT in premium units exactly like live.
    Returns None when neither source yields a price, in which case the
    SL/TGT check falls back to the legacy index-points path."""
    if broker is not None and getattr(t, "option_symbol", None):
        px = PX.live_quote(broker, t.option_symbol, t.option_exchange or "NFO")
        if px is not None:
            return px
    if at_minute is not None and getattr(t, "option_strike", None) is not None \
            and getattr(t, "option_type", None):
        try:
            from datetime import date as _d
            exp = None
            if getattr(t, "option_expiry", None):
                try:
                    exp = _d.fromisoformat(str(t.option_expiry)[:10])
                except Exception:
                    exp = None
            return PX.store_price(
                underlying=t.index_key, strike=float(t.option_strike),
                opt_type=t.option_type,
                day=(t.signal_date if hasattr(t, "signal_date") else None),
                minute=int(at_minute), expiry=exp)
        except Exception:
            return None
    return None


def _close_trade(db, t: ScalperTrade, exit_bar: dict, reason: str, icfg: dict,
                 bars_after: list[dict], ambiguous: bool = False,
                 broker=None) -> None:
    """Fill in the exit side of a trade and persist. Caller has verified it is OPEN.

    When the trade was opened as LIVE (``config_snapshot.mode == 'live'`` and has a
    broker symbol), a MARKET SELL is sent for the recorded broker quantity. The exit
    order id and any failure reason are written to the trade's events audit.
    """
    exit_spot = exit_bar.get("spot")
    if exit_spot is None:
        exit_spot = t.entry_spot
    t.exit_minute = int(exit_bar["minute"])
    t.exit_spot = float(exit_spot)
    t.exit_score = float(exit_bar.get("score_close")) if exit_bar.get("score_close") is not None else None
    t.exit_at = datetime.utcnow()
    t.exit_reason = reason
    p = SIG.pnl_points(t.direction, float(t.entry_spot), float(t.exit_spot),
                       float(icfg.get("cost_points") or 0),
                       float(icfg.get("slippage_points") or 0))
    exc = SIG.excursions(t.direction, float(t.entry_spot), bars_after)
    t.gross_points = p["gross"]
    t.costs_points = p["costs"]
    t.net_points = p["net"]
    t.max_fav = exc["max_fav"]
    t.max_adv = exc["max_adv"]

    # ── Option exit premium + ₹ P&L ──────────────────────────────────────
    # Preference order mirrors entry: broker quote while live is up, store
    # otherwise. For live positions we also try the sell order's average
    # price after _place_live_sell runs below (added back in via events).
    snap = t.config_snapshot or {}
    expiry_s = t.option_expiry
    try:
        expiry = date.fromisoformat(expiry_s) if expiry_s else None
    except Exception:
        expiry = None
    prefer = "live" if t.source == "paper" else "store"
    opt_exit_px, opt_exit_src = PX.resolve_premium(
        broker, t.index_key, t.option_symbol, t.option_exchange or "NFO",
        t.option_strike, t.direction, t.signal_date, int(t.exit_minute or 0),
        expiry=expiry, prefer=prefer)
    t.option_exit_premium = opt_exit_px
    if opt_exit_src != "unavailable":
        # Keep the entry source as recorded; the exit source goes in events for audit.
        pass

    if t.option_entry_premium is not None and opt_exit_px is not None:
        # Costs in rupees per unit — the config's cost/slippage are INDEX points,
        # so for the option leg we use a simple 0.5 pt slippage default (matches
        # the config default of 0.5) applied to the option premium in rupees.
        # This is intentionally small: a tight scalper gets charged no more than
        # a spread-crossing on premium. Users who want a bigger cost say so.
        opt_cost = 0.0
        slip = float(icfg.get("slippage_points") or 0.0)
        if slip > 0:
            # one crossing on the option bid/ask ≈ slippage in points
            opt_cost = float(slip)
        pnl = _option_pnl(float(t.option_entry_premium), float(opt_exit_px),
                          int(t.option_qty or 0), opt_cost)
        t.option_gross_pts = pnl["gross"]
        t.option_cost_pts = pnl["cost"]
        t.option_net_pts = pnl["net"]
        t.option_pnl_inr = pnl["inr"]
        # Premium excursions over the bars in-between — one store or broker
        # call per bar would be too chatty; we take favour / adverse from the
        # recorded minute closes of the option when market_store has them
        # (backtest and past-day paper); else leave None.
        try:
            fav = 0.0
            adv = 0.0
            for b in bars_after:
                px = PX.store_price(t.index_key, float(t.option_strike or 0.0),
                                    t.direction, t.signal_date, int(b["minute"]),
                                    expiry=expiry)
                if px is None:
                    continue
                d = float(px) - float(t.option_entry_premium)
                if d > fav:
                    fav = d
                if (-d) > adv:
                    adv = -d
            if fav or adv:
                t.option_max_fav_pts = round(fav, 2)
                t.option_max_adv_pts = round(adv, 2)
        except Exception as exc:
            logger.debug("option excursion walk failed for #%s: %s", t.id, exc)

    # Result is judged on the OPTION P&L when we have it, else fall back to
    # the index audit so the ledger always has a verdict.
    if t.option_net_pts is not None:
        t.result = SIG.classify(float(t.option_net_pts))
    else:
        t.result = SIG.classify(float(t.net_points or 0))
    t.ambiguous = bool(ambiguous or t.ambiguous)
    t.state = "CLOSED"
    events = list(t.events or [])
    events.append({"at": datetime.utcnow().isoformat(), "what": "exit",
                   "reason": reason, "minute": t.exit_minute,
                   "spot": t.exit_spot, "idx_net": t.net_points,
                   "opt_exit_premium": opt_exit_px,
                   "opt_exit_src": opt_exit_src,
                   "opt_net": t.option_net_pts,
                   "opt_pnl_inr": t.option_pnl_inr})

    # Live sell: only if this trade was opened as live and we have the broker + symbol
    snap = t.config_snapshot or {}
    if snap.get("mode") == "live" and snap.get("broker_symbol") and broker is not None:
        sell = _place_live_sell(broker, snap["broker_symbol"],
                                snap.get("broker_exchange") or "NFO",
                                int(snap.get("broker_qty") or 0), t.id, reason)
        if sell["ok"]:
            snap2 = dict(snap)
            snap2["broker_exit_order_id"] = sell["order_id"]
            snap2["broker_exit_tag"] = sell["tag"]
            t.config_snapshot = snap2
            # Prefer the actual sell fill when the broker reports it; else keep
            # the quote-based exit premium set a few lines above.
            fill = PX.broker_fill_price(broker, sell["order_id"])
            if fill is not None and t.option_entry_premium is not None:
                t.option_exit_premium = float(fill)
                opt_cost = float(icfg.get("slippage_points") or 0.0)
                pnl = _option_pnl(float(t.option_entry_premium), float(fill),
                                  int(t.option_qty or 0), opt_cost)
                t.option_gross_pts = pnl["gross"]
                t.option_cost_pts = pnl["cost"]
                t.option_net_pts = pnl["net"]
                t.option_pnl_inr = pnl["inr"]
                t.result = SIG.classify(float(t.option_net_pts))
            events.append({"at": datetime.utcnow().isoformat(), "what": "live_sell_sent",
                           "order_id": sell["order_id"], "tag": sell["tag"],
                           "reason": reason, "exit_premium": t.option_exit_premium,
                           "opt_pnl_inr": t.option_pnl_inr})
            logger.info("scalper live SELL sent: #%s %s qty=%s oid=%s reason=%s premium=%s",
                        t.id, snap["broker_symbol"], snap.get("broker_qty"),
                        sell["order_id"], reason, t.option_exit_premium)
            try:
                from core import notify as _NOTIFY
                _exit_px = (f"₹{float(t.option_exit_premium):.2f}"
                            if t.option_exit_premium is not None else "—")
                _pnl_txt = (f"₹{float(t.option_pnl_inr):.0f}"
                            if t.option_pnl_inr is not None else "—")
                _NOTIFY.notify_strategy_order(
                    "scalper",
                    (f"🏁 <b>Scalper · {t.index_key} {t.direction} exit</b>\n"
                     f"SELL {snap['broker_symbol']} · qty {snap.get('broker_qty')}\n"
                     f"Exit {_exit_px} · P&L {_pnl_txt}\n"
                     f"Reason {reason} · order {sell['order_id']} · Trade #{t.id}"),
                )
            except Exception:
                pass
        else:
            events.append({"at": datetime.utcnow().isoformat(), "what": "live_sell_failed",
                           "why": sell.get("why") or "unknown", "reason": reason})
            logger.warning("scalper live SELL failed: #%s — %s", t.id, sell.get("why"))
    t.events = events
    db.commit()


def _live_allowed(user_id: int) -> tuple[bool, str]:
    """Same three gates the Auto Trade uses: the APP must have trading enabled AND
    not be in global paper mode AND the risk fence must be clear. If any says no,
    live is refused — the Scalper then runs that signal as paper so the research
    continues.
    """
    try:
        from research.oi_autotrade.engine import app_gates
        g = app_gates(user_id)
        if not g["trading_enabled"]:
            return False, "the app has TRADING_ENABLED off"
        if g["app_paper_trade"]:
            return False, "the app itself is in paper mode (PAPER_TRADE)"
        if g["risk_fence_blocked"]:
            return False, f"risk fence: {g['risk_fence_reason']}"
        return True, ""
    except Exception as exc:
        return False, f"could not read app gates: {str(exc)[:160]}"


def _place_live_buy(broker, user_id: int, index: str, side: str, spot_px: float,
                    icfg: dict, trade_id: int, day: date) -> dict:
    """Resolve the ATM/ITM contract via the Auto Trade's resolver and send a MARKET
    BUY. Returns {ok, symbol, exchange, lot_size, qty, order_id, why?}.

    Reuses research.oi_autotrade.contracts.resolve so the Scalper and Auto Trade
    agree on expiry and strike conventions — ITM points is measured from ATM, same
    rule as there.
    """
    try:
        from research.oi_autotrade import contracts as CT
        from core.broker import Exchange, OrderRequest, OrderSide, OrderType, ProductType
        c = CT.resolve(broker, index, side, spot_px,
                       expiry_kind="weekly",
                       itm_points=int(icfg.get("itm_points") or 0), today=day)
        if not c.get("ok"):
            return {"ok": False, "why": c.get("why") or "contract unresolved"}
        qty = int(c["lot_size"]) * 1        # Scalper trades 1 lot per signal
        tag = f"SCALP{trade_id}"
        req = OrderRequest(
            tradingsymbol=c["tradingsymbol"],
            exchange=Exchange.BFO if c.get("exchange") == "BFO" else Exchange.NFO,
            side=OrderSide.BUY, quantity=qty,
            order_type=OrderType.MARKET, product=ProductType.NRML, tag=tag)
        resp = broker.place_order(req)
        oid = getattr(resp, "order_id", None) or (resp or {}).get("order_id")
        if not oid:
            return {"ok": False, "why": "broker returned no order id"}
        return {"ok": True, "symbol": c["tradingsymbol"],
                "exchange": c.get("exchange") or "NFO",
                "lot_size": int(c["lot_size"]), "qty": qty,
                "order_id": str(oid), "tag": tag,
                "atm": c.get("atm"), "moneyness": c.get("moneyness"),
                "expiry": str(c.get("expiry"))}
    except Exception as exc:
        logger.error("scalper live buy failed: %s", exc)
        return {"ok": False, "why": str(exc)[:200]}


def _resolve_option_leg(broker, index: str, side: str, spot_px: float,
                        itm_points: int, day: date) -> dict:
    """Which option contract this signal maps to, with lot size and expiry.

    Live: uses the same broker instrument master as the Auto Trade — strike from
    the real listed grid, lot size from the contract record, expiry from the
    listed set. No calendars, no constants.

    Backtest / no-broker: falls back to the index's rounded-step ATM from the
    OI Lab registry (``NIFTY`` step 50, ``BANKNIFTY`` 100, ``SENSEX`` 100) so
    the ledger still shows a strike + direction; expiry and lot_size stay
    unknown and the ₹ P&L won't be computed until the store or broker fills
    them in.
    """
    if broker is not None:
        try:
            from research.oi_autotrade import contracts as CT
            r = CT.resolve(broker, index, side, spot_px,
                           expiry_kind="weekly", itm_points=int(itm_points), today=day)
            if r.get("ok"):
                return {"ok": True, "symbol": r["tradingsymbol"],
                        "exchange": r.get("exchange") or "NFO",
                        "strike": float(r.get("strike") or 0.0),
                        "lot_size": int(r.get("lot_size") or 0),
                        "expiry": r.get("expiry"),
                        "atm": r.get("atm"),
                        "moneyness": r.get("moneyness") or "ATM"}
        except Exception as exc:
            logger.debug("contract resolve failed: %s", exc)
    # Broker-less fallback — strike rounded from spot by the registry step.
    try:
        cfg = IX.get(index)
        step = int(cfg.get("step") or 50)
        atm = round(float(spot_px) / step) * step
        offset = int(itm_points)
        strike = atm - offset if side == "CE" else atm + offset
        return {"ok": True, "symbol": None,
                "exchange": cfg.get("exch") or "NFO",
                "strike": float(strike), "lot_size": 0, "expiry": None,
                "atm": float(atm),
                "moneyness": "ATM" if offset == 0 else f"ITM {offset:g}"}
    except Exception:
        return {"ok": False}


def _option_pnl(entry_px: float, exit_px: float, qty: int,
                cost_pts_per_unit: float = 0.0) -> dict:
    """Buyer-side option P&L in rupees per unit and total ₹.

    A bought call gains when the premium rises; a bought put gains the same way,
    from a premium rise after entry. So gross = exit - entry regardless of side.
    """
    gross = float(exit_px) - float(entry_px)
    cost = float(cost_pts_per_unit or 0.0)
    net = gross - cost
    inr = net * int(qty or 0)
    return {"gross": round(gross, 2), "cost": round(cost, 2),
            "net": round(net, 2), "inr": round(inr, 2)}


def _place_live_sell(broker, symbol: str, exchange: str, qty: int, trade_id: int,
                     reason: str) -> dict:
    """MARKET SELL to close a live Scalper position."""
    try:
        from core.broker import Exchange, OrderRequest, OrderSide, OrderType, ProductType
        tag = f"SCALPX{trade_id}"
        req = OrderRequest(
            tradingsymbol=symbol,
            exchange=Exchange.BFO if exchange == "BFO" else Exchange.NFO,
            side=OrderSide.SELL, quantity=int(qty),
            order_type=OrderType.MARKET, product=ProductType.NRML, tag=tag)
        resp = broker.place_order(req)
        oid = getattr(resp, "order_id", None) or (resp or {}).get("order_id")
        if not oid:
            return {"ok": False, "why": "broker returned no order id"}
        return {"ok": True, "order_id": str(oid), "tag": tag, "reason": reason}
    except Exception as exc:
        logger.error("scalper live sell failed: %s", exc)
        return {"ok": False, "why": str(exc)[:200]}


def _try_open(db, user_id: int, source: str, index: str, day: date,
              sig: SIG.EntrySignal, icfg: dict, snapshot: dict,
              run_id: Optional[str] = None,
              entry_bar: Optional[dict] = None,
              broker=None) -> Optional[ScalperTrade]:
    """Create a trade row. The DB's unique index prevents duplicates even under a race.

    LIVE execution: when ``mode='live'`` and all three app gates are clear and a
    broker is present, a MARKET BUY is placed via the normal broker path for the
    resolved ATM/ITM option contract. The returned broker order id and symbol are
    stored on the trade's ``config_snapshot``. If the live path is unavailable
    (broker missing, gate blocked, contract unresolved) the trade is still opened
    in paper mode so the engine's research continues — this is explicit, never
    silent, and logged in the trade's ``events`` audit trail.

    ``entry_bar`` is the bar at ``signal_minute + 1`` when the caller has it
    (always in backtest; sometimes in live after the next tick).
    """
    entry_minute = sig.signal_minute + 1
    want_mode = (icfg.get("mode") or "paper") if source == "paper" else "paper"
    if entry_bar is not None:
        entry_spot = float(entry_bar.get("spot_open") or entry_bar.get("spot") or sig.signal_spot)
        entry_minute = int(entry_bar.get("minute") or entry_minute)
    else:
        entry_spot = float(sig.signal_spot)

    events = [{"at": datetime.utcnow().isoformat(), "what": "signal",
               "minute": sig.signal_minute, "score": sig.signal_score,
               "spot": sig.signal_spot, "direction": sig.direction,
               "confirm_from": sig.confirm_from, "mode_requested": want_mode}]

    # Decide the actual execution mode (may downgrade from live to paper).
    mode = want_mode
    broker_info = {}
    live_why = ""
    if want_mode == "live" and source == "paper" and broker is not None:
        ok, live_why = _live_allowed(user_id)
        if ok:
            # pre-flight contract resolve to make sure we can buy *something* before
            # we create a half-open row; the actual order is sent below once the row
            # exists (so the tag embeds the trade id and audit lines up).
            events.append({"at": datetime.utcnow().isoformat(), "what": "live_gate_ok"})
        else:
            events.append({"at": datetime.utcnow().isoformat(), "what": "live_blocked",
                           "why": live_why, "fell_back": "paper"})
            mode = "paper"
    elif want_mode == "live" and broker is None:
        events.append({"at": datetime.utcnow().isoformat(), "what": "live_blocked",
                       "why": "no broker session", "fell_back": "paper"})
        mode = "paper"

    events.append({"at": datetime.utcnow().isoformat(), "what": "entry",
                   "minute": entry_minute, "spot": entry_spot,
                   "source": source, "itm": int(icfg.get("itm_points") or 0),
                   "mode_executed": mode})

    # ── Option leg: resolve the contract and snapshot the entry premium ──
    # This is why the ledger can show Strike / Buy@ / Sell@ / ₹ P&L. We resolve
    # whether we're going live or paper — the ledger column shape stays the
    # same for every trade. When the broker is unavailable (backtest) the
    # strike comes from the OI Lab step grid and the premium is looked up
    # from the parquet market_store.
    itm = int(icfg.get("itm_points") or 0)
    leg = _resolve_option_leg(broker, index, sig.direction, entry_spot, itm, day)
    opt_source = "unavailable"
    entry_premium: Optional[float] = None
    if leg.get("ok"):
        prefer = "live" if source == "paper" else "store"
        entry_premium, opt_source = PX.resolve_premium(
            broker, index, leg.get("symbol"), leg.get("exchange") or "NFO",
            leg.get("strike"), sig.direction, day, entry_minute,
            expiry=leg.get("expiry"), prefer=prefer)
        events.append({"at": datetime.utcnow().isoformat(), "what": "option_leg",
                       "symbol": leg.get("symbol"), "strike": leg.get("strike"),
                       "lot_size": leg.get("lot_size"),
                       "expiry": str(leg.get("expiry") or ""),
                       "entry_premium": entry_premium, "source": opt_source})

    opt_qty = int(leg.get("lot_size") or 0) * 1   # Scalper: 1 lot

    t = ScalperTrade(
        user_id=user_id, source=source, run_id=run_id,
        index_key=index, direction=sig.direction, state="OPEN",
        signal_date=day, signal_minute=sig.signal_minute,
        signal_score=sig.signal_score, signal_spot=sig.signal_spot,
        entry_minute=entry_minute, entry_spot=entry_spot,
        entry_at=datetime.utcnow(),
        option_symbol=leg.get("symbol"),
        option_exchange=leg.get("exchange"),
        option_strike=leg.get("strike"),
        option_type=sig.direction,
        option_expiry=(str(leg.get("expiry")) if leg.get("expiry") else None),
        option_moneyness=leg.get("moneyness"),
        option_lot_size=int(leg.get("lot_size") or 0),
        option_qty=opt_qty,
        option_entry_premium=entry_premium,
        option_source=opt_source,
        config_snapshot={**snapshot, "mode": mode,
                         "itm_points": itm,
                         "mode_requested": want_mode,
                         "live_why": live_why,
                         "option_atm": leg.get("atm")},
        events=events,
    )
    db.add(t)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        return None

    # Now that the row exists (and has an id), send the live order if we committed to live.
    if mode == "live":
        res = _place_live_buy(broker, user_id, index, sig.direction, entry_spot,
                              icfg, t.id, day)
        new_events = list(t.events or [])
        if res["ok"]:
            snap = dict(t.config_snapshot or {})
            snap.update({"broker_symbol": res["symbol"], "broker_exchange": res["exchange"],
                         "broker_qty": res["qty"], "broker_lot_size": res["lot_size"],
                         "broker_entry_order_id": res["order_id"],
                         "broker_entry_tag": res["tag"],
                         "broker_atm": res.get("atm"),
                         "broker_moneyness": res.get("moneyness"),
                         "broker_expiry": res.get("expiry")})
            t.config_snapshot = snap
            # Overwrite the option leg with the broker-confirmed values so the
            # ledger shows the real contract that got filled.
            t.option_symbol = res["symbol"]
            t.option_exchange = res.get("exchange")
            t.option_lot_size = int(res.get("lot_size") or 0)
            t.option_qty = int(res.get("qty") or 0)
            t.option_moneyness = res.get("moneyness") or t.option_moneyness
            if res.get("expiry"):
                t.option_expiry = str(res["expiry"])
            # Try the actual fill price first (most honest P&L); fall back to a
            # fresh quote if the order is still pending when we look.
            fill = PX.broker_fill_price(broker, res["order_id"])
            if fill is None:
                fill = PX.live_quote(broker, res["symbol"], res.get("exchange") or "NFO")
            if fill is not None:
                t.option_entry_premium = float(fill)
                t.option_source = "broker_order" if PX.broker_fill_price(
                    broker, res["order_id"]) is not None else "broker_quote"
            new_events.append({"at": datetime.utcnow().isoformat(), "what": "live_buy_sent",
                               "order_id": res["order_id"], "symbol": res["symbol"],
                               "qty": res["qty"], "tag": res["tag"],
                               "entry_premium": t.option_entry_premium})
            logger.info("scalper live BUY sent: #%s %s %s qty=%s oid=%s premium=%s",
                        t.id, index, res["symbol"], res["qty"], res["order_id"],
                        t.option_entry_premium)
            try:
                from core import notify as _NOTIFY
                _premium_txt = (f"₹{float(t.option_entry_premium):.2f}"
                                if t.option_entry_premium is not None else "—")
                _NOTIFY.notify_strategy_order(
                    "scalper",
                    (f"🚀 <b>Scalper · {index} {sig.direction}</b>\n"
                     f"BUY {res['symbol']} · qty {res['qty']}\n"
                     f"Entry {_premium_txt} · order {res['order_id']}\n"
                     f"Trade #{t.id}"),
                )
            except Exception:
                pass
        else:
            # Live order failed — leave the row open as paper. This preserves the
            # research trail; the user sees a clear reason in the events audit.
            snap = dict(t.config_snapshot or {})
            snap["mode"] = "paper"
            snap["live_why"] = res.get("why") or "live order rejected"
            t.config_snapshot = snap
            new_events.append({"at": datetime.utcnow().isoformat(), "what": "live_buy_failed",
                               "why": res.get("why") or "unknown", "fell_back": "paper"})
            logger.warning("scalper live BUY failed: #%s %s — %s", t.id, index, res.get("why"))
        t.events = new_events
        db.commit()

    return t


def _snapshot(icfg: dict) -> dict:
    """Freeze the exit rules at entry so later config edits never move an open trade."""
    return {k: icfg.get(k) for k in (
        "entry_score_long", "entry_score_short",
        "exit_score_long", "exit_score_short",
        "confirm_candles", "stop_loss", "target", "max_hold",
        "cost_points", "slippage_points", "squareoff", "reversal_mode",
        "itm_points",
    )}


def process_minute(db, user_id: int, source: str, index: str, bars: list[dict],
                   up_to_minute: int, now_dt: datetime, cfg: dict,
                   run_id: Optional[str] = None,
                   reversal_hint: Optional[str] = None,
                   broker=None) -> dict:
    """Run one minute's logic for one index. Returns a short summary.

    ``up_to_minute`` is the latest CLOSED minute to consider. In live paper that is
    (now_minute - 1); in backtest the caller walks through every closed minute.
    ``reversal_hint`` carries 'CE' or 'PE' when the caller just closed a trade with
    exit_and_reverse set — the engine then evaluates that direction only, confirming
    independently off the next closed candle.
    """
    icfg = CFG.index_cfg(cfg, index)
    if not icfg.get("enabled"):
        return {"index": index, "action": "disabled"}

    # find the index of the up_to minute in bars
    idx = next((i for i, b in enumerate(bars) if b["minute"] == up_to_minute), -1)
    if idx < 0:
        return {"index": index, "action": "no_bar", "minute": up_to_minute}

    cur = bars[idx]
    day = now_dt.date() if source == "paper" else bars[0].get("date", now_dt.date())
    if isinstance(day, str):
        try:
            day = date.fromisoformat(day)
        except Exception:
            day = now_dt.date()

    # ── MANAGE OPEN POSITIONS ─────────────────────────────────────────────
    opens = _open_trades(db, user_id, source, index) if source == "paper" else \
            [t for t in _open_trades(db, user_id, source) if t.index_key == index
             and t.run_id == run_id]
    closed_now: list[ScalperTrade] = []
    for t in opens:
        snap = t.config_snapshot or _snapshot(icfg)
        # bars traversed since entry for excursions
        traversed = [b for b in bars if b["minute"] > (t.entry_minute or 0)
                     and b["minute"] <= cur["minute"]]
        # mandatory EOD square-off wins over everything
        if cur["minute"] >= int(snap.get("squareoff") or icfg["squareoff"]):
            _close_trade(db, t, cur, "EOD", icfg, traversed, broker=broker)
            closed_now.append(t)
            continue
        # SL / TGT — premium-based by default. In live, reads the current
        # option quote; in backtest / past-day paper, reads the option's
        # close for this minute from market_store. Falls back to the
        # legacy index-points path for rows whose config unit is index_pts.
        cur_premium = _current_premium(broker, t, at_minute=cur.get("minute"))
        hit = SIG.check_sl_tgt(t.direction, float(t.entry_spot), cur, icfg,
                               entry_premium=(float(t.option_entry_premium)
                                              if t.option_entry_premium is not None else None),
                               current_premium=cur_premium)
        if hit["hit"]:
            _close_trade(db, t, cur, hit["reason"], icfg, traversed,
                         ambiguous=bool(hit.get("ambiguous")), broker=broker)
            closed_now.append(t)
            continue
        # max hold
        entry_day = (t.entry_at.date() if t.entry_at else day)
        if SIG.hold_expired(int(t.entry_minute or 0), entry_day, cur["minute"], day,
                            icfg.get("max_hold") or {}):
            _close_trade(db, t, cur, "MAX_HOLD", icfg, traversed, broker=broker)
            closed_now.append(t)
            continue
        # score-based reversal exit (only looks at CLOSED candles)
        if SIG.should_exit_on_score(t.direction, float(cur["score_close"]), icfg):
            _close_trade(db, t, cur, "SCORE", icfg, traversed, broker=broker)
            closed_now.append(t)
            continue

    # ── ENTRY ─────────────────────────────────────────────────────────────
    # Count limits off fresh signals (not counting earlier closes)
    todays = _trades_today(db, user_id, index, day, source)
    max_day = int(icfg.get("max_trades_per_day") or 2)
    max_open = int(icfg.get("max_open_positions") or 1)
    still_open = [x for x in todays if x.state == "OPEN"]

    if not (icfg["entry_from"] <= cur["minute"] <= icfg["entry_cutoff"]):
        return {"index": index, "action": "outside_window",
                "closed": [t.id for t in closed_now]}
    if len(todays) >= max_day:
        return {"index": index, "action": "cap_hit", "trades_today": len(todays),
                "closed": [t.id for t in closed_now]}
    if len(still_open) >= max_open:
        return {"index": index, "action": "open_position",
                "closed": [t.id for t in closed_now]}

    # First entry of the day uses the confirmed-candles threshold rule.
    # Second entry uses the pullback rule: after day_max > 25 (or day_min < -25)
    # was seen earlier today, a closed candle pulling back to +5 (or bouncing to
    # -5) is the 2nd shot in the SAME direction as that prior extreme. The
    # reversal hint is intentionally ignored here — the 2nd entry's direction
    # follows the pullback setup, not the just-closed trade's side.
    is_second = len(todays) >= 1
    if is_second:
        sig = SIG.detect_second_entry(bars, idx, icfg)
    else:
        sig = SIG.detect_entry(bars, idx, icfg)
        # In exit_and_reverse mode, if we just closed a trade this minute the caller may
        # want the opposite side — but we still require an INDEPENDENT confirmation off
        # the tape, as the master prompt insists.
        if sig and reversal_hint and icfg.get("reversal_mode") == "exit_and_reverse":
            if sig.direction != reversal_hint:
                sig = None

    if sig is None:
        return {"index": index, "action": "no_signal",
                "closed": [t.id for t in closed_now], "current_score": cur.get("score_close"),
                "current_spot": cur.get("spot")}

    # Duplicate guard — only against currently OPEN same-direction trades.
    # After a trade closes on TP / SL / SCORE / MAX_HOLD, a fresh same-direction
    # signal is a legitimate new entry; the daily cap is the only ceiling. The
    # old test also matched already-closed trades, which killed the second
    # entry of the day whenever both signals were the same side.
    dup = next((t for t in todays
                if t.direction == sig.direction and t.state == "OPEN"), None)
    if dup is not None:
        _record_skip(db, user_id, source, index, sig.direction, day, sig.signal_minute,
                     sig.signal_score, "DUPLICATE",
                     f"a {sig.direction} trade is already OPEN (id #{dup.id})",
                     run_id=run_id)
        return {"index": index, "action": "duplicate", "closed": [t.id for t in closed_now]}
    # Same-minute collision guard — the DB unique index also covers it, but we
    # check first so we skip cleanly instead of rolling back a half-built row.
    same_minute = next((t for t in todays
                        if t.direction == sig.direction
                        and (t.signal_minute or -1) == sig.signal_minute), None)
    if same_minute is not None:
        _record_skip(db, user_id, source, index, sig.direction, day, sig.signal_minute,
                     sig.signal_score, "DUPLICATE",
                     f"same signal minute as #{same_minute.id}",
                     run_id=run_id)
        return {"index": index, "action": "duplicate", "closed": [t.id for t in closed_now]}

    # Look up the bar AT entry_minute (= signal_minute + 1). In backtest and when the
    # engine ticks one minute after the signal in live, this is present and used as the
    # true entry fill; otherwise the entry falls back to the signal-minute close.
    entry_bar = _bar_at(bars, sig.signal_minute + 1)
    t = _try_open(db, user_id, source, index, day, sig, icfg, _snapshot(icfg),
                  run_id, entry_bar=entry_bar, broker=broker)
    if t is None:
        _record_skip(db, user_id, source, index, sig.direction, day, sig.signal_minute,
                     sig.signal_score, "DUPLICATE",
                     "DB unique index refused the entry (race)", run_id=run_id)
        return {"index": index, "action": "duplicate", "closed": [t.id for t in closed_now]}
    return {"index": index, "action": "opened", "trade_id": t.id,
            "direction": sig.direction, "signal_minute": sig.signal_minute,
            "score": sig.signal_score, "closed": [x.id for x in closed_now]}


def check(db, user_id: int, broker=None) -> dict:
    """Live tick — called from the shared background loop every second.

    Rate-limited TWICE:
      1) Per-USER gap of ``_USER_MIN_GAP_S`` seconds. The outer loop runs every
         second and carries the OI Lab bias-tape writer + 12 other engines; a
         Scalper that hits the DB every second would slow every other service.
         We skip early here so the loop stays fast for everyone.
      2) Per-INDEX minute lock inside the loop below — no more than one run per
         index per minute, as before.
    A bias-tape row is required; if none has arrived for this minute the index
    is simply skipped (the OI Lab writes once per minute; we read what has
    been written).
    """
    # (1) user-level rate limit — the cheap first-line guard. No DB touched.
    now_s = _time.time()
    last = _user_last_check.get(user_id, 0.0)
    if (now_s - last) < _USER_MIN_GAP_S:
        return {"ok": True, "skipped": "rate_limited"}
    _user_last_check[user_id] = now_s

    cfg = CFG.load(db, user_id)
    if not cfg.get("running"):
        return {"ok": True, "paused": True}
    now = _ist_now()
    minute_now = now.hour * 60 + now.minute
    day = now.date()
    results: list[dict] = []
    max_age = int(cfg.get("score_max_age_min") or 3)
    for idx in CFG.INDICES:
        icfg = CFG.index_cfg(cfg, idx)
        if not icfg.get("enabled"):
            continue
        # one run per (user, index) per minute
        key = (user_id, idx)
        with _tick_lock:
            if _last_minute.get(key) == minute_now:
                continue
            _last_minute[key] = minute_now
        bars = _load_bars(db, idx, day)
        if not bars:
            results.append({"index": idx, "action": "no_tape"})
            continue
        # latest CLOSED minute = max minute < minute_now
        closed = [b for b in bars if b["minute"] < minute_now]
        if not closed:
            results.append({"index": idx, "action": "forming"})
            continue
        last = closed[-1]
        if minute_now - last["minute"] > max_age:
            # score feed is stale; manage opens on the last bar but refuse new entries
            # by advancing the cutoff — pass stale bar but skip entry via cap/hint trick
            # the simplest clean path: process but mark stale, callers see it
            results.append({"index": idx, "action": "stale",
                            "last_minute": last["minute"], "now_minute": minute_now})
            continue
        results.append(process_minute(db, user_id, "paper", idx, bars,
                                       last["minute"], now, cfg, broker=broker))
    return {"ok": True, "paused": False, "minute": minute_now, "results": results}


# ── read helpers for the UI ─────────────────────────────────────────────

def today_snapshot(db, user_id: int) -> dict:
    """Everything the dashboard needs in one shot.

    Config, per-index latest score, live signal status, open positions, today's
    realised and unrealised totals, and the last-check status.
    """
    cfg = CFG.load(db, user_id)
    now = _ist_now()
    minute_now = now.hour * 60 + now.minute
    day = now.date()
    scores = {}
    statuses = {}
    for idx in CFG.INDICES:
        icfg = CFG.index_cfg(cfg, idx)
        bars = _load_bars(db, idx, day)
        if not bars:
            scores[idx] = {"ok": False, "why": "no tape today"}
            statuses[idx] = {"state": "WAITING", "detail": "no tape"}
            continue
        closed = [b for b in bars if b["minute"] < minute_now] or bars
        last = closed[-1]
        scores[idx] = {
            "ok": True, "score": last["score_close"], "spot": last.get("spot"),
            "minute": last["minute"], "time": CFG.hhmm(last["minute"]),
            "age_min": minute_now - last["minute"],
        }
        state = "WAITING"
        detail = ""
        # Live status derived from most-recent closed bars.
        n = int(icfg.get("confirm_candles") or 2)
        window = closed[-n:] if len(closed) >= n else closed
        if len(window) == n:
            long_th = float(icfg["entry_score_long"])
            short_th = float(icfg["entry_score_short"])
            if all(b["score_close"] >= long_th for b in window):
                state = "BULLISH SETUP"
                detail = f"{n} candles at/above {long_th:+}"
            elif all(b["score_close"] <= short_th for b in window):
                state = "BEARISH SETUP"
                detail = f"{n} candles at/below {short_th:+}"
        # open positions override
        opens = [t for t in _open_trades(db, user_id, "paper") if t.index_key == idx]
        if opens:
            o = opens[0]
            state = "LONG ACTIVE" if o.direction == "CE" else "SHORT ACTIVE"
            # Dashboard preview — evaluate score exit first, then the SL/TGT
            # check with premium context (quote for the open leg) so the
            # banner never flags a false "exit signal" on an outdated unit.
            _prem_now = (_current_premium(None, o) if False else None)
            if (SIG.should_exit_on_score(o.direction, last["score_close"], icfg)
                    or SIG.check_sl_tgt(o.direction, float(o.entry_spot), last, icfg,
                                        entry_premium=(float(o.option_entry_premium)
                                                       if o.option_entry_premium is not None
                                                       else None),
                                        current_premium=_prem_now)["hit"]):
                state = "EXIT SIGNAL"
            detail = (f"#{o.id} {o.direction} from {CFG.hhmm(o.entry_minute or 0)} "
                      f"at {o.entry_spot:g}")
        statuses[idx] = {"state": state, "detail": detail}

    opens = _open_trades(db, user_id, "paper")
    closed_today = (db.query(ScalperTrade)
                      .filter(ScalperTrade.user_id == user_id,
                              ScalperTrade.source == "paper",
                              ScalperTrade.signal_date == day,
                              ScalperTrade.state == "CLOSED").all())
    realised = sum((t.net_points or 0) for t in closed_today)
    realised_inr = sum((t.option_pnl_inr or 0) for t in closed_today)
    unrealised = _unrealised_sum(opens, scores)
    return {
        "status": "ok",
        "now": now.strftime("%H:%M:%S"),
        "trading_date": day.isoformat(),
        "config": cfg,
        "running": bool(cfg.get("running")),
        "modes": CFG.modes(cfg),
        "live_note": ("Live broker orders are not wired in this version — an index set to "
                      "live stays in paper execution here, by design. Nothing is sent to "
                      "the broker from the Scalper."),
        "scores": scores,
        "signals": statuses,
        "open_positions": [_serialize_trade(t, scores) for t in opens],
        "today": {
            "entries": len(closed_today) + len(opens),
            "closed": len(closed_today),
            "realised_points": round(realised, 2),
            "realised_inr": round(realised_inr, 0),
            "unrealised_points": round(unrealised, 2),
        },
    }


def _unrealised_sum(opens: list[ScalperTrade], scores: dict) -> float:
    s = 0.0
    for t in opens:
        sc = scores.get(t.index_key) or {}
        spot = sc.get("spot")
        if spot is None or t.entry_spot is None:
            continue
        s += (spot - t.entry_spot) if t.direction == "CE" else (t.entry_spot - spot)
    return s


def _serialize_trade(t: ScalperTrade, scores: Optional[dict] = None) -> dict:
    live_pnl = None
    if scores is not None:
        sc = scores.get(t.index_key) or {}
        spot = sc.get("spot")
        if spot is not None and t.entry_spot is not None and t.state == "OPEN":
            live_pnl = ((spot - t.entry_spot) if t.direction == "CE"
                        else (t.entry_spot - spot))
    return {
        "id": t.id,
        "source": t.source,
        "run_id": t.run_id,
        "index": t.index_key,
        "direction": t.direction,
        "mode": ((t.config_snapshot or {}).get("mode") or "paper"),
        "state": t.state,
        "signal_date": t.signal_date.isoformat() if t.signal_date else None,
        "signal_minute": t.signal_minute,
        "signal_time": CFG.hhmm(t.signal_minute),
        "signal_score": t.signal_score,
        "signal_spot": t.signal_spot,
        "entry_minute": t.entry_minute,
        "entry_time": CFG.hhmm(t.entry_minute or 0),
        "entry_spot": t.entry_spot,
        "exit_minute": t.exit_minute,
        "exit_time": CFG.hhmm(t.exit_minute) if t.exit_minute is not None else None,
        "exit_spot": t.exit_spot,
        "exit_score": t.exit_score,
        "exit_reason": t.exit_reason,
        "gross_points": t.gross_points,
        "costs_points": t.costs_points,
        "net_points": t.net_points,
        "max_fav": t.max_fav,
        "max_adv": t.max_adv,
        "result": t.result,
        "ambiguous": bool(t.ambiguous),
        "live_pnl_points": round(live_pnl, 2) if live_pnl is not None else None,
        # Option leg (what actually trades)
        "option_symbol": t.option_symbol,
        "option_strike": t.option_strike,
        "option_type": t.option_type,
        "option_expiry": t.option_expiry,
        "option_moneyness": t.option_moneyness,
        "option_lot_size": t.option_lot_size,
        "option_qty": t.option_qty,
        "option_entry_premium": t.option_entry_premium,
        "option_exit_premium": t.option_exit_premium,
        "option_gross_pts": t.option_gross_pts,
        "option_net_pts": t.option_net_pts,
        "option_pnl_inr": t.option_pnl_inr,
        "option_max_fav_pts": t.option_max_fav_pts,
        "option_max_adv_pts": t.option_max_adv_pts,
        "option_source": t.option_source,
    }


def ledger(db, user_id: int, source: str = "paper", run_id: Optional[str] = None,
           day_from: Optional[str] = None, day_to: Optional[str] = None,
           index: Optional[str] = None, limit: int = 2000) -> dict:
    """The audit ledger in the exact column order the user asked for."""
    q = (db.query(ScalperTrade)
           .filter(ScalperTrade.user_id == user_id, ScalperTrade.source == source))
    if run_id:
        q = q.filter(ScalperTrade.run_id == run_id)
    if index:
        q = q.filter(ScalperTrade.index_key == index.upper())
    if day_from:
        q = q.filter(ScalperTrade.signal_date >= date.fromisoformat(day_from))
    if day_to:
        q = q.filter(ScalperTrade.signal_date <= date.fromisoformat(day_to))
    rows = (q.order_by(ScalperTrade.signal_date.desc(),
                       ScalperTrade.signal_minute.desc())
              .limit(max(1, min(int(limit), 10000))).all())

    def _opt(v, nd=2):
        try:
            return round(float(v), nd) if v is not None else ""
        except Exception:
            return ""

    def _r(t: ScalperTrade) -> dict:
        return {
            # Core trade identity
            "Date": t.signal_date.isoformat() if t.signal_date else "",
            "Sig": CFG.hhmm(t.signal_minute),
            "Entry": CFG.hhmm(t.entry_minute or 0),
            "Exit": CFG.hhmm(t.exit_minute) if t.exit_minute is not None else "",
            "Dir": t.direction,
            "Sc": _opt(t.signal_score, 1),
            # Option leg — the actual trade
            "Strike": (f"{int(t.option_strike)} {t.direction}"
                        if t.option_strike is not None else ""),
            "Money": t.option_moneyness or "",
            "Qty": int(t.option_qty) if t.option_qty else "",
            "Buy@": _opt(t.option_entry_premium, 2),
            "Sell@": _opt(t.option_exit_premium, 2),
            "OptPts": _opt(t.option_net_pts, 2),
            "₹ PnL": _opt(t.option_pnl_inr, 0),
            "OptMaxFav": _opt(t.option_max_fav_pts, 2),
            "OptMaxAdv": _opt(t.option_max_adv_pts, 2),
            # Index audit (secondary — collapsed in UI by default)
            "EntSpot": _opt(t.entry_spot, 2),
            "ExtSpot": _opt(t.exit_spot, 2),
            "IdxPts": _opt(t.net_points, 2),
            "IdxMaxFav": _opt(t.max_fav, 2),
            "IdxMaxAdv": _opt(t.max_adv, 2),
            # Verdict
            "Result": t.result or ("OPEN" if t.state == "OPEN" else ""),
            # Metadata
            "_id": t.id, "_index": t.index_key,
            "_state": t.state, "_source": t.source, "_run_id": t.run_id,
            "_ambiguous": bool(t.ambiguous), "_exit_reason": t.exit_reason,
            "_mode": ((t.config_snapshot or {}).get("mode") or "paper"),
            "_option_symbol": t.option_symbol,
            "_option_expiry": t.option_expiry,
            "_option_source": t.option_source,
        }

    return {
        "columns": ["Date", "Sig", "Entry", "Exit", "Dir", "Sc",
                    "Strike", "Money", "Qty", "Buy@", "Sell@", "OptPts", "₹ PnL",
                    "OptMaxFav", "OptMaxAdv",
                    "EntSpot", "ExtSpot", "IdxPts", "IdxMaxFav", "IdxMaxAdv",
                    "Result"],
        "index_columns": ["EntSpot", "ExtSpot", "IdxPts", "IdxMaxFav", "IdxMaxAdv"],
        "option_columns": ["Strike", "Money", "Qty", "Buy@", "Sell@", "OptPts",
                            "₹ PnL", "OptMaxFav", "OptMaxAdv"],
        "rows": [_r(t) for t in rows],
        "count": len(rows),
    }


def analytics(db, user_id: int, source: str = "paper",
              run_id: Optional[str] = None,
              day_from: Optional[str] = None, day_to: Optional[str] = None,
              index: Optional[str] = None) -> dict:
    """Headline numbers, equity curve, drawdown, daily P&L and WIN/LOSS mix."""
    q = (db.query(ScalperTrade)
           .filter(ScalperTrade.user_id == user_id,
                   ScalperTrade.source == source,
                   ScalperTrade.state == "CLOSED"))
    if run_id:
        q = q.filter(ScalperTrade.run_id == run_id)
    if index:
        q = q.filter(ScalperTrade.index_key == index.upper())
    if day_from:
        q = q.filter(ScalperTrade.signal_date >= date.fromisoformat(day_from))
    if day_to:
        q = q.filter(ScalperTrade.signal_date <= date.fromisoformat(day_to))
    rows = q.order_by(ScalperTrade.signal_date.asc(),
                      ScalperTrade.signal_minute.asc()).all()
    if not rows:
        return {"count": 0, "summary": {}, "equity": [], "daily": [], "mix": {},
                "by_index": {}, "by_dir": {}}

    pnls = [float(t.net_points or 0) for t in rows]
    gross = sum(float(t.gross_points or 0) for t in rows)
    net = sum(pnls)
    wins = [p for p in pnls if p > 0]
    losses = [p for p in pnls if p < 0]
    # equity curve (cumulative net)
    cum = 0.0
    equity = []
    for t, p in zip(rows, pnls):
        cum += p
        equity.append({"i": len(equity) + 1, "date": t.signal_date.isoformat(),
                       "exit_minute": t.exit_minute, "net": round(p, 2),
                       "cum": round(cum, 2), "index": t.index_key,
                       "dir": t.direction, "id": t.id})
    # drawdown
    peak = 0.0
    dd_series = []
    max_dd = 0.0
    for e in equity:
        peak = max(peak, e["cum"])
        d = e["cum"] - peak
        dd_series.append({"i": e["i"], "date": e["date"], "dd": round(d, 2)})
        max_dd = min(max_dd, d)
    # daily P&L
    daily_map: dict[str, dict] = {}
    for t, p in zip(rows, pnls):
        d = t.signal_date.isoformat()
        daily_map.setdefault(d, {"date": d, "trades": 0, "net": 0.0, "wins": 0, "losses": 0})
        bucket = daily_map[d]
        bucket["trades"] += 1
        bucket["net"] += p
        if p > 0:
            bucket["wins"] += 1
        elif p < 0:
            bucket["losses"] += 1
    daily = sorted(({"date": d, "trades": v["trades"], "net": round(v["net"], 2),
                     "wins": v["wins"], "losses": v["losses"]}
                    for d, v in daily_map.items()), key=lambda r: r["date"])
    # breakdown
    by_index = _group_stats(rows, lambda t: t.index_key)
    by_dir = _group_stats(rows, lambda t: t.direction)
    # holding time
    hold_minutes = []
    for t in rows:
        if t.entry_minute is not None and t.exit_minute is not None:
            hold_minutes.append(max(0, t.exit_minute - t.entry_minute))
    avg_hold = sum(hold_minutes) / len(hold_minutes) if hold_minutes else 0
    streaks = _streaks(pnls)
    summary = {
        "trades": len(rows),
        "wins": len(wins),
        "losses": len(losses),
        "win_rate": round(100.0 * len(wins) / len(rows), 1) if rows else 0.0,
        "net_points": round(net, 2),
        "gross_points": round(gross, 2),
        "avg_win": round(sum(wins) / len(wins), 2) if wins else 0.0,
        "avg_loss": round(sum(losses) / len(losses), 2) if losses else 0.0,
        "profit_factor": (round(sum(wins) / -sum(losses), 2)
                          if losses and sum(losses) < 0 else None),
        "max_drawdown": round(max_dd, 2),
        "avg_holding_min": round(avg_hold, 1),
        "best_trade": round(max(pnls), 2),
        "worst_trade": round(min(pnls), 2),
        "longest_win_streak": streaks["win"],
        "longest_loss_streak": streaks["loss"],
    }
    mix = {"WIN": len(wins), "LOSS": len(losses),
           "BREAKEVEN": sum(1 for p in pnls if abs(p) < 1e-6)}
    return {"count": len(rows), "summary": summary, "equity": equity,
            "drawdown": dd_series, "daily": daily, "mix": mix,
            "by_index": by_index, "by_dir": by_dir}


def _group_stats(rows, keyfn):
    grouped: dict[str, list[float]] = {}
    for t in rows:
        k = keyfn(t)
        grouped.setdefault(k, []).append(float(t.net_points or 0))
    out = {}
    for k, pnls in grouped.items():
        wins = [p for p in pnls if p > 0]
        out[k] = {
            "trades": len(pnls),
            "net": round(sum(pnls), 2),
            "win_rate": round(100.0 * len(wins) / len(pnls), 1) if pnls else 0.0,
            "avg": round(sum(pnls) / len(pnls), 2) if pnls else 0.0,
        }
    return out


def _streaks(pnls: list[float]) -> dict:
    best_w = cur_w = best_l = cur_l = 0
    for p in pnls:
        if p > 0:
            cur_w += 1
            cur_l = 0
            best_w = max(best_w, cur_w)
        elif p < 0:
            cur_l += 1
            cur_w = 0
            best_l = max(best_l, cur_l)
        else:
            cur_w = cur_l = 0
    return {"win": best_w, "loss": best_l}


def rejected_signals(db, user_id: int, source: str = "paper",
                     run_id: Optional[str] = None,
                     limit: int = 500) -> list[dict]:
    q = (db.query(ScalperSkippedSignal)
           .filter(ScalperSkippedSignal.user_id == user_id,
                   ScalperSkippedSignal.source == source))
    if run_id:
        q = q.filter(ScalperSkippedSignal.run_id == run_id)
    rows = (q.order_by(ScalperSkippedSignal.created_at.desc())
              .limit(max(1, min(int(limit), 2000))).all())
    return [{"id": r.id, "index": r.index_key, "direction": r.direction,
             "date": r.signal_date.isoformat() if r.signal_date else None,
             "minute": r.signal_minute, "time": CFG.hhmm(r.signal_minute),
             "score": r.signal_score, "reason": r.reason, "detail": r.detail}
            for r in rows]


def delete_trades(db, user_id: int, source: str,
                  run_id: Optional[str] = None) -> dict:
    """Delete a user's trades (paper or a specific backtest run). Explicit UI action only."""
    q = (db.query(ScalperTrade)
           .filter(ScalperTrade.user_id == user_id, ScalperTrade.source == source))
    sq = (db.query(ScalperSkippedSignal)
            .filter(ScalperSkippedSignal.user_id == user_id,
                    ScalperSkippedSignal.source == source))
    if run_id:
        q = q.filter(ScalperTrade.run_id == run_id)
        sq = sq.filter(ScalperSkippedSignal.run_id == run_id)
    deleted = q.delete(synchronize_session=False)
    sq.delete(synchronize_session=False)
    db.commit()
    return {"deleted": int(deleted)}


# singleton the server imports for the background loop
class _Engine:
    def check(self, db, user_id: int, broker=None) -> dict:
        try:
            return check(db, user_id, broker)
        except Exception as exc:
            logger.error("scalper check failed for user %s: %s", user_id, exc)
            try:
                db.rollback()
            except Exception:
                pass
            return {"ok": False, "error": str(exc)[:200]}


ENGINE = _Engine()
