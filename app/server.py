"""
FastAPI application — main server setup.
Mounts API routes, WebSocket, serves React frontend.
"""
import os
import sys
import uuid
import json
import asyncio
from pathlib import Path
from datetime import time as dtime, datetime

# Ensure project root is importable
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from contextlib import asynccontextmanager
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from app.websocket_manager import ws_manager
from app.routes.auth_routes import router as auth_router
from app.routes.trading_routes import router as trading_router
from app.routes.strategy_routes import router as strategy_router
from app.routes.dashboard_routes import router as dashboard_router
from app.routes.cumulative_volume_routes import router as cv_router
from app.routes.strategy1_routes import router as s1_router
from app.routes.strategy2_routes import router as s2_router
from app.routes.strategy3_routes import router as s3_router
from app.routes.strategy4_routes import router as s4_router
from app.routes.strategy5_routes import router as s5_router
from app.routes.strategy6_routes import router as s6_router
from app.routes.strategy7_routes import router as s7_router
from app.routes.strategy8_routes import router as s8_router
from app.routes.strategy9_routes import router as s9_router
from app.routes.strategy10_routes import router as s10_router
from app.routes.strategy11_routes import router as s11_router
from app.routes.strategy12_routes import router as s12_router
from app.routes.equity_strategy_routes import router as equity_strategy_router
from app.routes.fourth_candle_routes import router as fourth_candle_router
from app.routes.fourth_candle_equity_routes import router as fourth_candle_equity_router
from app.routes.hammer_breakout_routes import router as hammer_breakout_router
from app.routes.hunter_routes import router as hunter_router
from app.routes.my_equity_routes import router as my_equity_router
from app.routes.institutional_flow_routes import router as institutional_flow_router
from app.routes.wyckoff_routes import router as wyckoff_router
from app.routes.nifty_open_reversion_routes import router as nifty_open_reversion_router
from app.routes.vwap_options_routes import router as vwap_options_router
from app.routes.index_straddle_routes import router as index_straddle_router
from app.routes.market_store_routes import router as market_store_router
from app.routes.options_lab_routes import router as options_lab_router
from app.routes.cas_game_routes import router as cas_game_router
from app.routes.range_lab_routes import router as range_lab_router
from app.routes.pas_routes import router as pas_router
from app.routes.calendar_ratio_routes import router as calendar_ratio_router
from app.routes.ema_breakout_routes import router as ema_breakout_router
from app.routes.flux_lab_routes import router as flux_lab_router
from app.routes.oi_lab_routes import router as oi_lab_router
from app.routes.oi_bias_routes import router as oi_bias_router
from app.routes.oi_autotrade_routes import router as oi_autotrade_router
from app.routes.scalper_routes import router as scalper_router
from app.routes.oi_xray2_routes import router as oi_xray2_router
from app.routes.kal_ka_setup_routes import router as kal_ka_setup_router
from app.routes.gap_score_orb_routes import router as gap_score_orb_router
from app.routes.anchored_vwap_routes import router as anchored_vwap_router
from app.routes.data_ingestion_routes import router as data_ingestion_router
from app.routes.portfolio_routes import router as portfolio_router
from app.routes.manual_trading_routes import router as manual_trading_router
from app.routes.settings_routes import router as settings_router
from app.routes.risk_routes import router as risk_router
from app.routes.madhav_routes import router as madhav_router
from app.routes.research_routes import router as research_router
from core.logger import get_logger

logger = get_logger("server")

FRONTEND_DIR = Path(__file__).resolve().parent.parent / "frontend" / "dist"
STRATEGY_CHECK_INTERVAL = 1  # seconds — fast loop for low-latency triggers


async def _strategy_background_loop():
    """
    Background task: runs strategy check every STRATEGY_CHECK_INTERVAL seconds
    for ALL users with active Zerodha sessions.
    """
    # Brief delay to let server finish startup
    await asyncio.sleep(5)
    print("[BG] Strategy loop: starting checks.", flush=True)

    while True:
        try:
            await asyncio.sleep(STRATEGY_CHECK_INTERVAL)

            now = datetime.now()
            # Only run during market hours on weekdays (Mon-Fri 9:15 - 15:30)
            if now.weekday() >= 5:  # Saturday / Sunday
                continue
            if now.time() < dtime(9, 15) or now.time() > dtime(15, 30):
                continue

            # Run DB query in a thread to avoid blocking the event loop
            loop = asyncio.get_running_loop()
            active_user_ids = await loop.run_in_executor(None, _get_active_user_ids)

            if not active_user_ids:
                continue

            for uid in active_user_ids:
                try:
                    await loop.run_in_executor(None, _run_strategies_for_user, uid)
                except Exception as e:
                    print(f"[BG] Strategy check error user {uid}: {e}", flush=True)

            # ── Broadcast strategy state via WebSocket ──
            # Send the FULL get_status() payload (not just state/is_active/ltp)
            # so the dashboard never loses trade_log / trade / signal_type
            # data via a thin WS message overwriting the REST response.
            try:
                from app.routes.strategy1_routes import _get_strategy as _get_s1
                from app.routes.strategy2_routes import _get_strategy as _get_s2
                from app.routes.strategy3_routes import _get_strategy as _get_s3
                from app.routes.strategy4_routes import _get_strategy as _get_s4
                from app.routes.strategy5_routes import _get_strategy as _get_s5
                from app.routes.strategy6_routes import _get_strategy as _get_s6
                from app.routes.strategy7_routes import _get_strategy as _get_s7
                from app.routes.strategy8_routes import _get_strategy as _get_s8
                from app.routes.strategy9_routes import _get_strategy as _get_s9
                from app.routes.strategy10_routes import _get_strategy as _get_s10
                from app.routes.strategy11_routes import _get_strategy as _get_s11
                from app.routes.strategy12_routes import _get_strategy as _get_s12
                payload = {}
                for label, getter in [("s1", _get_s1), ("s2", _get_s2), ("s3", _get_s3), ("s4", _get_s4), ("s5", _get_s5), ("s6", _get_s6), ("s7", _get_s7), ("s8", _get_s8), ("s9", _get_s9), ("s10", _get_s10), ("s11", _get_s11), ("s12", _get_s12)]:
                    strat = getter(user_id=active_user_ids[0])
                    try:
                        status = strat.get_status()
                        # Make payload JSON-safe (datetimes / dates / Enums).
                        payload[label] = json.loads(json.dumps(status, default=str))
                    except Exception as exc:
                        # Fall back to thin payload if get_status() blows up.
                        payload[label] = {
                            "state": strat.state.value if hasattr(strat.state, "value") else str(strat.state),
                            "is_active": strat.is_active,
                            "current_ltp": getattr(strat, "current_ltp", 0),
                            "_error": str(exc),
                        }
                await ws_manager.broadcast("strategy_update", payload)
            except Exception:
                pass  # non-critical
        except asyncio.CancelledError:
            print("[BG] Strategy loop cancelled.", flush=True)
            break
        except Exception as e:
            print(f"[BG] Strategy loop error: {e}", flush=True)
            await asyncio.sleep(10)  # back off on error


_ACTIVE_USERS_TTL_S = 30.0
_active_users_cache: dict = {"at": 0.0, "ids": []}


def _get_active_user_ids() -> list[int]:
    """Who has a live Zerodha session today, looked up at most every 30 seconds.

    The loop ticks once a second so triggers stay prompt, but this answer changes only when
    somebody logs in — asking the database 23,000 times a trading day costs CPU on both services
    and buys nothing.
    """
    import time as _t
    if _t.time() - _active_users_cache["at"] < _ACTIVE_USERS_TTL_S:
        return _active_users_cache["ids"]
    ids = _query_active_user_ids()
    _active_users_cache.update(at=_t.time(), ids=ids)
    return ids


def _query_active_user_ids() -> list[int]:
    """Synchronous helper — queries DB for active sessions today. Runs in executor."""
    from core.database import get_db_session
    from core.models import ZerodhaSession
    from datetime import date
    db = get_db_session()
    try:
        sessions = db.query(ZerodhaSession).filter(
            ZerodhaSession.login_date == date.today()
        ).all()
        return [s.user_id for s in sessions]
    except Exception as e:
        print(f"[BG] DB query error: {e}", flush=True)
        return []
    finally:
        db.close()


def _run_strategies_for_user(uid: int):
    """Synchronous helper — runs strategy checks for one user. Runs in executor."""
    from core.database import get_db_session
    from core.broker import get_user_broker
    from core.auth import UserZerodhaAuth
    from app.routes.strategy1_routes import _get_strategy as _get_s1, _get_cv_data
    from app.routes.strategy2_routes import _get_strategy as _get_s2
    from app.routes.strategy3_routes import _get_strategy as _get_s3
    from app.routes.strategy4_routes import _get_strategy as _get_s4, _get_spot_price as _get_s4_spot
    from app.routes.strategy5_routes import _get_strategy as _get_s5, _get_spot_price as _get_s5_spot
    from app.routes.strategy6_routes import _get_strategy as _get_s6, _get_spot_price as _get_s6_spot
    from app.routes.strategy7_routes import _get_strategy as _get_s7
    from app.routes.strategy8_routes import _get_strategy as _get_s8
    from app.routes.strategy9_routes import _get_strategy as _get_s9

    db = get_db_session()
    try:
        broker = get_user_broker(db, uid)
        if not broker.is_kite_connected:
            return

        authenticated = UserZerodhaAuth.is_authenticated(db, uid)
        cv_data = None
        spot_price = 0

        strategy = _get_s1(broker, uid)
        if strategy.is_active:
            if cv_data is None:
                cv_data = _get_cv_data(broker, authenticated)
                spot_price = cv_data.get("spot_price", 0)
            strategy.check(cv_data, spot_price)

        s2 = _get_s2(broker, uid)
        if s2.is_active and s2.state.value in ("POSITION_OPEN", "ORDER_PLACED"):
            if cv_data is None:
                cv_data = _get_cv_data(broker, authenticated)
                spot_price = cv_data.get("spot_price", 0)
            s2.check(cv_data, spot_price)

        s3 = _get_s3(broker, uid)
        if s3.is_active:
            if cv_data is None:
                cv_data = _get_cv_data(broker, authenticated)
                spot_price = cv_data.get("spot_price", 0)
            s3.check(cv_data, spot_price)

        s4 = _get_s4(broker, uid)
        # Continue driving check() while a position is open even after
        # the user has stopped the strategy — otherwise SL/TGT promotion
        # and the 15:15 auto square-off would be silently skipped.
        if s4.is_active or getattr(s4.state, "value", str(s4.state)) == "POSITION_OPEN":
            s4_spot = _get_s4_spot(broker, authenticated)
            s4.check(s4_spot)

        s5 = _get_s5(broker, uid)
        if s5.is_active or getattr(s5.state, "value", str(s5.state)) == "POSITION_OPEN":
            s5_spot = _get_s5_spot(broker, authenticated)
            s5.check(s5_spot)

        s6 = _get_s6(broker, uid)
        if s6.is_active or getattr(s6.state, "value", str(s6.state)) == "POSITION_OPEN":
            s6_spot = _get_s6_spot(broker, authenticated)
            s6.check(s6_spot)

        s7 = _get_s7(broker, uid)
        # S7 must keep ticking while authed so the live LTP feed (chart
        # & spot card) updates even before Start, and SL/TGT promotion
        # plus 15:15 squareoff continue after Stop.
        if authenticated and (s7.is_active or s7.ce_symbol or s7.pe_symbol or getattr(s7.state, "value", str(s7.state)) == "POSITION_OPEN"):
            s7.check()

        s8 = _get_s8(broker, uid)
        if authenticated and (s8.is_active or s8.ce_symbol or s8.pe_symbol or getattr(s8.state, "value", str(s8.state)) == "POSITION_OPEN"):
            s8.check()

        s9 = _get_s9(broker, uid)
        if authenticated and (s9.is_active or s9.ce_symbol or s9.pe_symbol or getattr(s9.state, "value", str(s9.state)) == "POSITION_OPEN"):
            s9.check()

        from app.routes.strategy10_routes import _get_strategy as _get_s10
        s10 = _get_s10(broker, uid)
        if s10.is_active or s10.has_open_positions:
            s10.check()

        # S11 — positional VWAP/prev-VWAP. Tick while active OR while any pair
        # is still open (positions carry across days).
        from app.routes.strategy11_routes import _get_strategy as _get_s11
        s11 = _get_s11(broker, uid)
        if s11.is_active or s11.has_open_positions:
            s11.check()

        # S12 — 200 EMA pull-back (intraday NIFTY options). Tick while active
        # OR while a position is open so the hidden SL/Target engine and the
        # 15:15 square-off keep running even after a manual Stop.
        from app.routes.strategy12_routes import _get_strategy as _get_s12
        s12 = _get_s12(broker, uid)
        if authenticated and (s12.is_active
                              or getattr(s12.state, "value", str(s12.state)) == "POSITION_OPEN"):
            s12.check()

        # Equity Prev-Month-VWAP Holding (swing, delivery). Tick while active OR
        # while any holding is open (positions carry across days & token refresh).
        from app.routes.equity_strategy_routes import _get_strategy as _get_eqhold
        eqh = _get_eqhold(broker, uid)
        if authenticated and (eqh.is_active or eqh._open or eqh.cfg.get("auto_start")):
            eqh.check()

        # 4th-Candle Strategy (buys ATM CE/PE on breakout; NRML positional).
        from app.routes.fourth_candle_routes import _get_strategy as _get_fourthc
        fc = _get_fourthc(broker, uid)
        if authenticated and (fc.is_active or fc.cfg.get("auto_start")):
            fc.check()

        # 4th-Candle CASH-EQUITY Strategy (LONG/SHORT the stock; MIS/CNC).
        from app.routes.fourth_candle_equity_routes import _get_strategy as _get_fourthc_eq
        fce = _get_fourthc_eq(broker, uid)
        if authenticated and (fce.is_active or fce.cfg.get("auto_start")):
            fce.check()

        # Hammer at 3/6-Month Low breakout (daily swing; CNC delivery). Tick
        # while active OR while any position is open — swings carry across days.
        from app.routes.hammer_breakout_routes import _get_strategy as _get_hammer
        hb = _get_hammer(broker, uid)
        if authenticated and (hb.is_active or hb.cfg.get("auto_start") or hb.has_open_positions):
            hb.check()

        # NIFTY open ±offset mean reversion (index signal → spot/option legs).
        from app.routes.nifty_open_reversion_routes import _get_strategy as _get_nor
        nor = _get_nor(broker, uid)
        if authenticated and (nor.is_active or nor.cfg.auto_start or nor.has_open_positions):
            nor.check()

        # VWAP Options Engine (NIFTY index options; paper by default).
        from app.routes.vwap_options_routes import _get_strategy as _get_vwapopt
        vo = _get_vwapopt(broker, uid, db)
        if authenticated and (vo.is_active or vo.cfg.get("auto_start")):
            vo.check()

        # OI Lab paper engine: NIFTY/SENSEX Gann x OI signals on paper (never places orders).
        if authenticated:
            try:
                from research.oi_lab.paper import ENGINE as _oi_paper
                _oi_paper.check(uid, broker)
            except Exception as exc:
                print(f"[BG] OI Lab paper engine error user {uid}: {exc}", flush=True)

        # OI Lab bias tape: stores the X-Ray's "who is in control" score once a minute so the
        # session can be replayed later. Reads the OI Lab's own snapshot and writes its own
        # table — it changes nothing in the OI Lab and places no orders.
        if authenticated:
            try:
                from research.oi_lab.bias_tape import record as _bias_record
                from research.oi_lab.live import SERVICE as _oi_service
                _bias_record(db, broker, _oi_service)
            except Exception as exc:
                print(f"[BG] OI bias tape error user {uid}: {exc}", flush=True)

        # OI bias auto-trader: runs straight after the tape so it reads this minute's score.
        # Paper unless its own mode is live AND the app is out of paper mode AND the risk
        # fence is down — checked in its own _live_allowed and nowhere else. Open positions
        # (held BTST until target or expiry) are managed even when auto-entry is off.
        if authenticated:
            try:
                from research.oi_autotrade.engine import ENGINE as _oi_auto
                _oi_auto.check(db, uid, broker)
            except Exception as exc:
                print(f"[BG] OI auto-trade error user {uid}: {exc}", flush=True)

        # Scalper (OI Lab → Scalper): score-based intraday paper engine. Reads the OI Lab
        # bias tape (does not compute a score) and writes to its own table. Paper only —
        # no broker path exists. Isolated from every other engine and the OI Lab itself.
        if authenticated:
            try:
                from research.scalper.engine import ENGINE as _scalper
                _scalper.check(db, uid, broker)
            except Exception as exc:
                print(f"[BG] Scalper error user {uid}: {exc}", flush=True)

        # Gap + Score + 5-min ORB: spot-signal strategy. Per-index paper/live, reads the
        # 09:19 bias-tape score for direction, waits for an OR break, holds to 15:15 EOD
        # exit. Self-rate-limited (3–10s). Isolated — no other engine's state is touched.
        if authenticated:
            try:
                from research.gap_score_orb.engine import ENGINE as _gso
                _gso.tick(db, uid, broker)
            except Exception as exc:
                print(f"[BG] Gap+Score+ORB error user {uid}: {exc}", flush=True)

        # Flux Strategy Test Lab: live paper trading with the same engine the backtest uses.
        # Rate-limited inside (20s) and PAPER only — this module has no order path at all.
        if authenticated:
            try:
                from research.flux_lab.live import ENGINE as _flux_paper
                _flux_paper.check(db, uid, broker)
            except Exception as exc:
                print(f"[BG] Flux Lab paper error user {uid}: {exc}", flush=True)

        # CAS Game Play: idle until you press Start, and it places real orders only when its own
        # mode is live and the app itself is out of paper mode.
        if authenticated:
            try:
                from research.cas_game.live import ENGINE as _cas
                _cas.check(db, uid, broker)
            except Exception as exc:
                print(f"[BG] CAS game error user {uid}: {exc}", flush=True)

        # 20 EMA Single Candle Breakout: idle until you press Start. Real orders need its own
        # live mode AND the app out of paper mode AND the risk fence down — the same three
        # gates as every other desk, checked in its own _order and nowhere else.
        if authenticated:
            try:
                from research.ema_breakout.live import ENGINE as _ema_breakout
                _ema_breakout.check(db, uid, broker)
            except Exception as exc:
                print(f"[BG] EMA breakout error user {uid}: {exc}", flush=True)

        # 5 & 60 Minute Range: idle until you press Start. Real orders need its own live mode
        # AND the app out of paper mode AND the risk fence down.
        if authenticated:
            try:
                from research.range_lab.live import ENGINE as _range
                _range.check(db, uid, broker)
            except Exception as exc:
                print(f"[BG] Range lab error user {uid}: {exc}", flush=True)

        # Short strangle desk: idle until you press Start. Real orders need its own live mode
        # AND the app out of paper mode AND the risk fence down — the same three gates as the
        # other desks, checked in its own _order and nowhere else.
        if authenticated:
            try:
                from research.index_straddle.live import ENGINE as _strangle
                _strangle.check(db, uid, broker)
            except Exception as exc:
                print(f"[BG] Strangle desk error user {uid}: {exc}", flush=True)


        # Hunter: one automatic scan of the NIFTY 500 after the close, so the stage board is
        # ready in the evening. Rate-limited inside (once a day) and a screener only — no orders.
        if authenticated:
            try:
                from research.hunter import service as _hunter
                _hunter.tick(db, uid, broker)
            except Exception as exc:
                print(f"[BG] Hunter scan error user {uid}: {exc}", flush=True)

        # My Equity Workspace: level / target / stop alerts and the two daily digests.
        # Also warms a few stocks' daily candles so the page itself never waits on Zerodha.
        # Both are rate-limited inside (30s for alerts, 60s for the warmer), so this loop's
        # one-second cadence never turns into a stream of Zerodha calls.
        if authenticated:
            try:
                from app.routes.my_equity_routes import _service as _me_service
                from research.my_equity import alerts as _me_alerts
                _me_svc = _me_service(db, uid)
                if _me_svc.broker is not None:
                    _me_alerts.tick(db, uid, _me_svc)
                    _me_svc.warm(db, uid, limit=2)
                    # Auto F&O: only for stocks you explicitly opted in, once per level per day,
                    # and the order path still refuses in paper mode or behind the risk fence.
                    from research.my_equity import autofno as _me_auto
                    for _d in _me_auto.check(db, uid, _me_svc):
                        print(f"[BG] auto-fno {uid}: {_d}", flush=True)
            except Exception as exc:
                print(f"[BG] My Equity Workspace error user {uid}: {exc}", flush=True)
    finally:
        db.close()


def _ensure_columns(engine, table: str, columns: dict[str, str]) -> None:
    """Add any missing columns to an existing table (no-op when they are there).

    Works on Postgres and SQLite; a failure is logged, never fatal."""
    try:
        import sqlalchemy as sa
        insp = sa.inspect(engine)
        if table not in insp.get_table_names():
            return
        have = {c["name"] for c in insp.get_columns(table)}
        missing = {k: v for k, v in columns.items() if k not in have}
        if not missing:
            return
        with engine.begin() as conn:
            for name, ddl in missing.items():
                conn.execute(sa.text(f'ALTER TABLE {table} ADD COLUMN "{name}" {ddl}'))
        print(f"[LIFESPAN] {table}: added column(s) {', '.join(missing)}.", flush=True)
    except Exception as exc:
        print(f"[LIFESPAN] column check on {table} failed (non-fatal): {exc}", flush=True)


@asynccontextmanager
async def lifespan(app: FastAPI):
    print("[LIFESPAN] Trading server starting up …", flush=True)

    # ── Log Railway outbound IP (for Zerodha whitelisting) ──
    # Prints the public egress IP on every deploy. Find it in Railway
    # → Deploy Logs by searching for "OUTBOUND IP".
    try:
        import urllib.request
        for svc in ("https://api.ipify.org", "https://ifconfig.me/ip", "https://checkip.amazonaws.com"):
            try:
                with urllib.request.urlopen(svc, timeout=4) as r:
                    ip = r.read().decode().strip()
                    if ip:
                        print(f"[LIFESPAN] ===== OUTBOUND IP: {ip}  (whitelist this in Zerodha) =====", flush=True)
                        app.state.outbound_ip = ip
                        break
            except Exception:
                continue
        else:
            print("[LIFESPAN] OUTBOUND IP: could not resolve (no egress to ipify/ifconfig/aws).", flush=True)
    except Exception as e:
        print(f"[LIFESPAN] OUTBOUND IP lookup error (non-fatal): {e}", flush=True)

    # Ensure all DB tables exist (safe on fresh Railway Postgres)
    try:
        from core.database import engine, Base
        from core import models  # noqa: F401 — registers all models
        Base.metadata.create_all(bind=engine)
        print("[LIFESPAN] Database tables verified / created.", flush=True)
        # create_all never ALTERs an existing table, so columns added to a model
        # after its table was first created need a nudge. Idempotent and safe.
        _ensure_columns(engine, "my_equity_stocks", {
            "category": "VARCHAR(12) DEFAULT 'SWING'",
            "sector": "VARCHAR(60)",
            "industry": "VARCHAR(90)",
            "sector_source": "VARCHAR(8)",
            "alerts_on": "BOOLEAN DEFAULT TRUE",
            "alert_state": "JSONB DEFAULT '{}'::jsonb",
            "auto_fno": "BOOLEAN DEFAULT FALSE",
        })
        # OI auto-trade v3: optional stop loss and the exit rule each position was opened with
        _ensure_columns(engine, "oi_auto_position", {
            "stop_price": "DOUBLE PRECISION",
            "exit_spec": "JSONB",
        })
        _ensure_columns(engine, "institutional_stock_activity", {
            "company": "VARCHAR(120)",
            "holding_pct": "NUMERIC(10,4)",
        })
        # Scalper: option leg columns added later so the ledger shows the
        # contract bought, premium in/out and ₹ P&L instead of only index audit.
        _ensure_columns(engine, "scalper_trade", {
            "option_symbol": "VARCHAR(40)",
            "option_exchange": "VARCHAR(8)",
            "option_strike": "DOUBLE PRECISION",
            "option_type": "VARCHAR(2)",
            "option_expiry": "VARCHAR(12)",
            "option_moneyness": "VARCHAR(10)",
            "option_lot_size": "INTEGER",
            "option_qty": "INTEGER",
            "option_entry_premium": "DOUBLE PRECISION",
            "option_exit_premium": "DOUBLE PRECISION",
            "option_gross_pts": "DOUBLE PRECISION",
            "option_cost_pts": "DOUBLE PRECISION",
            "option_net_pts": "DOUBLE PRECISION",
            "option_pnl_inr": "DOUBLE PRECISION",
            "option_max_fav_pts": "DOUBLE PRECISION",
            "option_max_adv_pts": "DOUBLE PRECISION",
            "option_source": "VARCHAR(16)",
        })
    except Exception as e:
        print(f"[LIFESPAN] DB init error (non-fatal): {e}", flush=True)

    # Start background loop (it self-delays 30s before first run)
    task = asyncio.create_task(_strategy_background_loop())

    # Risk-fence watcher (P&L lock + day-loss control)
    try:
        from core.risk_fence import watcher_loop as _risk_watcher
        risk_task = asyncio.create_task(_risk_watcher(5))
        print("[LIFESPAN] Risk-fence watcher started.", flush=True)
    except Exception as exc:
        risk_task = None
        print(f"[LIFESPAN] Risk-fence watcher failed: {exc}", flush=True)

    # Hard auto-squareoff fence (15:15 IST default)
    try:
        from core.auto_squareoff import fence_loop as _aso_loop, CUTOFF
        aso_task = asyncio.create_task(_aso_loop(30))
        print(f"[LIFESPAN] Auto-squareoff fence armed for {CUTOFF.strftime('%H:%M')} IST.", flush=True)
    except Exception as exc:
        aso_task = None
        print(f"[LIFESPAN] Auto-squareoff fence failed: {exc}", flush=True)

    # Resume the manual-trading SL/Target monitor for any persisted trades.
    # Without this, monitored positions are unprotected after a server
    # restart until the next /monitor/status poll — unacceptable on Railway.
    try:
        from app.routes.manual_trading_routes import _monitor as _mt_monitor
        if _mt_monitor._trades:
            _mt_monitor._ensure_running()
            print(
                f"[LIFESPAN] Manual SL/Target monitor resumed for "
                f"{len(_mt_monitor._trades)} persisted trade(s).",
                flush=True,
            )
    except Exception as exc:
        print(f"[LIFESPAN] Manual monitor resume failed: {exc}", flush=True)

    print("[LIFESPAN] Server ready.", flush=True)
    yield
    for t in (task, locals().get('risk_task'), locals().get('aso_task')):
        if t is None:
            continue
        t.cancel()
        try:
            await t
        except asyncio.CancelledError:
            pass
    print("[LIFESPAN] Server shut down.", flush=True)


app = FastAPI(
    title="QuantFlux",
    description="Multi-User Automated Trading System",
    version="2.0.0",
    lifespan=lifespan,
)

# Rate-limiting error handler
from slowapi import _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded
from app.routes.auth_routes import limiter
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)

# CORS — allow React dev server + production domain
from config import settings as app_settings

app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=app_settings.CORS_ORIGIN_REGEX,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
)

# ── API Routes ─────────────────────────────────────
app.include_router(auth_router, prefix="/api/auth", tags=["Auth"])
app.include_router(trading_router, prefix="/api/trading", tags=["Trading"])
app.include_router(strategy_router, prefix="/api/strategies", tags=["Strategies"])
app.include_router(dashboard_router, prefix="/api/dashboard", tags=["Dashboard"])
app.include_router(cv_router, prefix="/api/strategy1", tags=["Strategy1-CumulativeVolume"])
app.include_router(s1_router, prefix="/api/strategy1-trade", tags=["Strategy1-GannCV"])
app.include_router(s2_router, prefix="/api/strategy2-trade", tags=["Strategy2-OptionSell"])
app.include_router(s3_router, prefix="/api/strategy3-trade", tags=["Strategy3-CvVwapEmaAdx"])
app.include_router(s4_router, prefix="/api/strategy4-trade", tags=["Strategy4-HighLowRetest"])
app.include_router(s5_router, prefix="/api/strategy5-trade", tags=["Strategy5-GannRange"])
app.include_router(s6_router, prefix="/api/strategy6-trade", tags=["Strategy6-CallPutLines"])
app.include_router(s7_router, prefix="/api/strategy7-trade", tags=["Strategy7-StrikeLines"])
app.include_router(s8_router, prefix="/api/strategy8-trade", tags=["Strategy8-Reverse"])
app.include_router(s9_router, prefix="/api/strategy9-trade", tags=["Strategy9-LineOfControl"])
app.include_router(s10_router, prefix="/api/strategy10-trade", tags=["Strategy10-EquityIntraday"])
app.include_router(s11_router, prefix="/api/strategy11-trade", tags=["Strategy11-VwapPvwap"])
app.include_router(s12_router, prefix="/api/strategy12-trade", tags=["Strategy12-EmaPullback"])
app.include_router(equity_strategy_router, prefix="/api/equity-strategy/pmvwap-holding", tags=["Equity-PMVwapHolding"])
app.include_router(fourth_candle_router, prefix="/api/equity-strategy/fourth-candle", tags=["Equity-FourthCandle"])
app.include_router(fourth_candle_equity_router, prefix="/api/equity-strategy/fourth-candle-cash", tags=["Equity-FourthCandleCash"])
app.include_router(hammer_breakout_router, prefix="/api/equity-strategy/hammer-breakout", tags=["Equity-HammerBreakout"])
app.include_router(hunter_router, prefix="/api/equity-strategy/hunter", tags=["Equity-Hunter"])
app.include_router(my_equity_router, prefix="/api/equity-strategy/my-workspace", tags=["Equity-MyWorkspace"])
app.include_router(institutional_flow_router,
                   prefix="/api/equity-strategy/institutional-flow",
                   tags=["Equity-InstitutionalFlow"])
app.include_router(wyckoff_router, prefix="/api/wyckoff", tags=["Wyckoff"])
app.include_router(nifty_open_reversion_router, prefix="/api/nifty-open-reversion", tags=["NiftyOpenReversion"])
app.include_router(vwap_options_router, prefix="/api/index-strategy/vwap-options", tags=["Index-VWAPOptions"])
app.include_router(index_straddle_router, prefix="/api/index-strategy/straddle", tags=["Index-StraddleEngine"])
app.include_router(market_store_router, prefix="/api/market-store", tags=["MarketStore"])
app.include_router(options_lab_router, prefix="/api/index-strategy/options-lab", tags=["Index-OptionsLab"])
app.include_router(oi_lab_router, prefix="/api/index-strategy/oi-lab", tags=["Index-OILab"])
app.include_router(oi_bias_router, prefix="/api/index-strategy/oi-lab/bias-tape", tags=["Index-OIBiasTape"])
app.include_router(oi_autotrade_router, prefix="/api/index-strategy/oi-lab/autotrade", tags=["Index-OIAutoTrade"])
app.include_router(scalper_router, prefix="/api/index-strategy/oi-lab/scalper", tags=["Index-OIScalper"])
app.include_router(oi_xray2_router, prefix="/api/index-strategy/oi-lab/xray2", tags=["Index-OIXRay2"])
app.include_router(kal_ka_setup_router, prefix="/api/index-strategy/oi-lab/xray2/kal-ka-setup", tags=["Index-KalKaSetup"])
app.include_router(gap_score_orb_router, prefix="/api/index-strategy/gap-score-orb", tags=["Index-GapScoreORB"])
app.include_router(anchored_vwap_router, prefix="/api/index-strategy/anchored-vwap", tags=["Index-AnchoredVWAP"])
app.include_router(flux_lab_router, prefix="/api/index-strategy/flux-lab", tags=["Index-FluxLab"])
app.include_router(cas_game_router, prefix="/api/index-strategy/cas-game", tags=["Index-CASGame"])
app.include_router(range_lab_router, prefix="/api/index-strategy/range-lab", tags=["Index-RangeLab"])
app.include_router(pas_router, prefix="/api/index-strategy/price-action", tags=["Index-PriceAction"])
app.include_router(calendar_ratio_router, prefix="/api/index-strategy/calendar-ratio", tags=["Index-CalendarRatio"])
app.include_router(ema_breakout_router, prefix="/api/index-strategy/ema-breakout", tags=["Index-EmaBreakout"])
app.include_router(data_ingestion_router, prefix="/api/data-ingestion", tags=["DataIngestion"])
app.include_router(portfolio_router, prefix="/api/portfolio", tags=["PortfolioAnalytics"])
app.include_router(manual_trading_router, prefix="/api/manual", tags=["ManualTrading"])
app.include_router(settings_router, prefix="/api/settings", tags=["Settings"])
app.include_router(risk_router, prefix="/api/risk", tags=["RiskFence"])
app.include_router(madhav_router, prefix="/api/madhav", tags=["Madhav"])
app.include_router(research_router, prefix="/api/research", tags=["Research"])

# ── Boot ID — changes every server restart → frontend forces re-login ──
_BOOT_ID = uuid.uuid4().hex

@app.get("/api/boot_id")
def get_boot_id():
    return {"boot_id": _BOOT_ID}


@app.get("/api/health")
def healthcheck():
    """Lightweight health check — no DB, no imports."""
    import os
    return {
        "status": "ok",
        "port": os.getenv("PORT", "8000"),
        "boot_id": _BOOT_ID,
    }


@app.get("/api/outbound-ip")
def get_outbound_ip():
    """
    Return this deployment's public outbound IP — the one to whitelist
    in your Zerodha developer profile. Cached at startup; refreshes live
    if the cache is empty.
    """
    import urllib.request
    cached = getattr(app.state, "outbound_ip", None)
    if cached:
        return {"ip": cached, "source": "startup_cache", "boot_id": _BOOT_ID}

    for svc in ("https://api.ipify.org", "https://ifconfig.me/ip", "https://checkip.amazonaws.com"):
        try:
            with urllib.request.urlopen(svc, timeout=4) as r:
                ip = r.read().decode().strip()
                if ip:
                    app.state.outbound_ip = ip
                    return {"ip": ip, "source": svc, "boot_id": _BOOT_ID}
        except Exception:
            continue
    return {"ip": None, "error": "could not resolve outbound IP", "boot_id": _BOOT_ID}


# ── WebSocket ──────────────────────────────────────
@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket):
    await ws_manager.connect(ws)
    try:
        while True:
            data = await ws.receive_text()
            # Client can send commands via WS if needed
    except WebSocketDisconnect:
        await ws_manager.disconnect(ws)


# ── Serve React frontend (production build) ───────
from fastapi.responses import FileResponse

@app.get("/api/debug/frontend")
def debug_frontend():
    """Diagnostic: check if frontend/dist exists."""
    exists = FRONTEND_DIR.exists()
    files = sorted(str(f.relative_to(FRONTEND_DIR)) for f in FRONTEND_DIR.rglob("*") if f.is_file()) if exists else []
    return {"frontend_dir": str(FRONTEND_DIR), "exists": exists, "files": files[:50]}

# Vite fingerprints every bundle, so an asset URL names exactly one build and can be cached
# forever. index.html must NOT be: it is what points at the current bundle. Served without a
# Cache-Control header, browsers fall back to heuristic caching and may keep yesterday's
# index.html, which then asks for a bundle this deploy no longer has — a 404, an empty #root
# and a page that spins forever. These two headers are the whole fix.
IMMUTABLE = "public, max-age=31536000, immutable"
ALWAYS_REVALIDATE = "no-cache, must-revalidate"


class ImmutableAssets(StaticFiles):
    """dist/assets/* — content-hashed names, safe to cache for a year."""

    def file_response(self, *args, **kwargs):
        response = super().file_response(*args, **kwargs)
        response.headers["Cache-Control"] = IMMUTABLE
        return response


def _html(path):
    """index.html, revalidated on every load. The ETag keeps that to a cheap 304."""
    return FileResponse(path, headers={"Cache-Control": ALWAYS_REVALIDATE})


if FRONTEND_DIR.exists():
    # Serve static assets (JS, CSS, images) from dist/assets/
    assets_dir = FRONTEND_DIR / "assets"
    if assets_dir.exists():
        app.mount("/assets", ImmutableAssets(directory=str(assets_dir)), name="static-assets")

    @app.get("/{full_path:path}")
    async def serve_frontend(full_path: str):
        """SPA catch-all: serve file if exists, otherwise index.html."""
        file_path = FRONTEND_DIR / full_path
        if full_path and file_path.is_file():
            # anything unhashed (index.html, manifests, icons) must be revalidated too
            if file_path.suffix.lower() in (".html", ".json", ".webmanifest"):
                return _html(file_path)
            return FileResponse(file_path)
        return _html(FRONTEND_DIR / "index.html")
