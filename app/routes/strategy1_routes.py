"""
API routes for Strategy 1 — Gann + Cumulative Volume.
Endpoints: start, stop, check (trigger), status, config.
"""
import json
from datetime import datetime, date
from fastapi import APIRouter, Depends
from pydantic import BaseModel
from typing import Optional
from sqlalchemy.orm import Session
from sqlalchemy import select

from config import settings
from core.logger import get_logger
from core.database import get_db
from core.auth import login_required
from core.broker import Broker, get_user_broker
from core.models import OrderHistory
from strategies.strategy1_gann_cv import Strategy1GannCV

router = APIRouter()
logger = get_logger("api.strategy1")

# Per-user strategy instances
_user_strategies: dict[int, Strategy1GannCV] = {}
_last_backtest: Optional[dict] = None


class Strategy1Config(BaseModel):
    sl_points: float = 45
    target_points: float = 55
    lot_size: int = 65
    cv_threshold: int = 150_000
    strike_interval: int = 50
    sl_proximity: float = 5
    target_proximity: float = 5
    gann_target: bool = False
    re_entry: bool = False


def _get_strategy(broker: Broker = None, user_id: int = 0) -> Strategy1GannCV:
    if user_id in _user_strategies:
        strat = _user_strategies[user_id]
        if broker and broker._kite is not None:
            strat.broker = broker
        return strat

    config = _load_config()
    if broker is None:
        broker = Broker()

    strat = Strategy1GannCV(broker, config)
    if strat.restore_state():
        logger.info(f"Strategy 1 state restored for user {user_id}: {strat.state.value}")

    _user_strategies[user_id] = strat
    return strat


def _load_config() -> dict:
    config_file = settings.DATA_DIR / "strategy_configs" / "strategy1_gann_cv.json"
    if config_file.exists():
        try:
            return json.loads(config_file.read_text()).get("params", {})
        except json.JSONDecodeError:
            pass
    return {}


def _save_config(params: dict):
    config_file = settings.DATA_DIR / "strategy_configs" / "strategy1_gann_cv.json"
    config_file.parent.mkdir(parents=True, exist_ok=True)
    data = {"params": params}
    config_file.write_text(json.dumps(data, indent=2))


def _is_broker_authenticated_for_user(db, user_id: int) -> bool:
    try:
        from core.auth import UserZerodhaAuth
        return UserZerodhaAuth.is_authenticated(db, user_id)
    except Exception:
        return False


def _get_cv_data(broker: Broker, authenticated: bool) -> dict:
    """Get cumulative volume data from the CV strategy."""
    from app.routes.cumulative_volume_routes import (
        _get_strategy as get_cv_strategy,
    )
    cv_strategy = get_cv_strategy(authenticated, broker)
    return cv_strategy.compute(broker_authenticated=authenticated)


# ── Endpoints ──────────────────────────────────────


@router.get("/status")
async def get_status(user_id: int = Depends(login_required), db: Session = Depends(get_db)):
    """
    Return the current cached strategy state.

    IMPORTANT: This is a pure read — it does NOT run strategy.check().
    A GET endpoint must not mutate or place orders. Fresh state is produced
    by the 2 s background loop in app/server.py and by POST /check from the
    frontend timer; this handler simply returns whatever they last wrote.
    """
    broker = get_user_broker(db, user_id)
    strategy = _get_strategy(broker, user_id)
    return strategy.get_status()


@router.post("/start")
async def start_strategy(config: Strategy1Config, user_id: int = Depends(login_required), db: Session = Depends(get_db)):
    """Start the strategy with given config."""
    params = config.model_dump()
    _save_config(params)

    broker = get_user_broker(db, user_id)
    strat = Strategy1GannCV(broker, params)
    strat.start(params)
    _user_strategies[user_id] = strat
    return strat.get_status()


@router.post("/stop")
async def stop_strategy(user_id: int = Depends(login_required), db: Session = Depends(get_db)):
    """Stop the strategy."""
    broker = get_user_broker(db, user_id)
    _get_strategy(broker, user_id).stop()
    return _get_strategy(broker, user_id).get_status()


@router.post("/check")
async def check_strategy(user_id: int = Depends(login_required), db: Session = Depends(get_db)):
    """
    Trigger a strategy check cycle.
    Fetches fresh CV data, runs entry/fill/exit logic.
    Called every ~60s by the frontend.
    """
    broker = get_user_broker(db, user_id)
    authenticated = _is_broker_authenticated_for_user(db, user_id)
    strategy = _get_strategy(broker, user_id)
    if not strategy.is_active:
        return strategy.get_status()

    try:
        cv_data = _get_cv_data(broker, authenticated)
        spot_price = cv_data.get("spot_price", 0)
        result = strategy.check(cv_data, spot_price)
        result["cv_value"] = cv_data.get("last_cumulative_volume", 0)
        result["spot_price"] = spot_price
        return result
    except Exception as e:
        logger.error(f"Strategy check failed: {e}")
        status = strategy.get_status()
        status["error"] = str(e)
        return status


@router.put("/config")
async def update_config(config: Strategy1Config, user_id: int = Depends(login_required), db: Session = Depends(get_db)):
    """Update saved config. Applies live to an already-running strategy."""
    params = config.model_dump()
    _save_config(params)

    # If a strategy instance is already loaded for this user, push the new
    # config into it so toggles like `gann_target` take effect immediately
    # (including recomputing SL/target on an already-open position).
    strat = _user_strategies.get(user_id)
    if strat is not None:
        strat.apply_config(params)
    return {"status": "updated", "config": params}


@router.post("/backtest")
async def run_backtest(config: Strategy1Config, user_id: int = Depends(login_required), db: Session = Depends(get_db)):
    """
    Run the strategy on the full day's data and return
    simulated signal, entry, exit, and PnL.
    Uses real option candle data when broker is authenticated.
    """
    global _last_backtest
    params = config.model_dump()
    broker = get_user_broker(db, user_id)
    authenticated = _is_broker_authenticated_for_user(db, user_id)

    strategy = Strategy1GannCV(broker, params)

    try:
        cv_data = _get_cv_data(broker, authenticated)
    except Exception as e:
        logger.error(f"Backtest CV data fetch failed: {e}")
        return {"status": "error", "message": str(e)}

    result = strategy.backtest(cv_data, broker_authenticated=authenticated)

    # Persist backtest result to disk and in-memory
    _last_backtest = result
    _save_backtest_result(result)

    return result


@router.get("/backtest/latest")
async def get_latest_backtest():
    """Return the most recent backtest result (from memory or disk)."""
    global _last_backtest
    if _last_backtest:
        return _last_backtest
    # Try loading from disk
    result = _load_backtest_result()
    if result:
        _last_backtest = result
        return result
    return {"status": "no_backtest", "message": "No backtest has been run yet"}


TRADE_HISTORY_FILE = settings.DATA_DIR / "trade_history" / "strategy1_trades.json"
ORDER_HISTORY_FILE = settings.DATA_DIR / "trade_history" / "order_history.json"


@router.get("/history")
async def get_trade_history(user_id: int = Depends(login_required), db: Session = Depends(get_db)):
    """Return historical orders grouped by date.

    Past-day data is sourced from the `order_history` Postgres table —
    this is critical on Railway where the local disk is wiped on every
    deploy. Today's live orders are also persisted on each call so the
    DB always has an up-to-date snapshot, even without an explicit
    end-of-day snapshot call.

    A legacy JSON file (`order_history.json`) is merged in as a
    one-way fallback so any data captured before this change still
    shows up.
    """
    today_str = datetime.now().strftime("%Y-%m-%d")

    # 1) Persist today's live orders to DB (idempotent upsert by order_id)
    try:
        broker = get_user_broker(db, user_id)
        raw_orders = broker.get_orders() or []
        if raw_orders:
            today_orders = [_normalize_order(o) for o in raw_orders]
            _persist_orders_to_db(db, user_id, today_str, today_orders)
    except Exception as e:
        logger.debug(f"history: live order pull failed (non-fatal): {e}")

    # 2) Persist OI Auto Trade positions into order_history (paper + live).
    #    Idempotent upsert by order_id. This is the ONE place that writes OI
    #    Auto Trade trades to the history table, so aged-out live orders AND
    #    every paper trade become permanent DB rows that survive restart.
    try:
        n = _upsert_oi_autotrade_into_history(db, user_id)
        if n:
            logger.debug(f"history: upserted {n} oi-autotrade rows into order_history")
    except Exception as e:
        logger.debug(f"history: oi autotrade upsert skipped (non-fatal): {e}")

    # 3) Read full history back from DB (now includes OI Auto Trade rows)
    history = _load_order_history_from_db(db, user_id)

    # 4) Merge legacy JSON-file rows for any dates not already in DB,
    #    AND drop any individual order_ids that already exist in the DB
    #    (prevents the same order showing up under both its real date
    #    and a mis-bucketed date during the heal transition).
    legacy = _load_order_history_legacy()
    if legacy:
        existing_dates = {d.get("date") for d in history}
        existing_oids = {
            o.get("order_id")
            for day in history
            for o in (day.get("orders") or [])
            if o.get("order_id")
        }
        for day in legacy:
            d = day.get("date")
            if not d:
                continue
            if d in existing_dates:
                continue
            filtered = [
                o for o in (day.get("orders") or [])
                if o.get("order_id") not in existing_oids
            ]
            if filtered:
                history.append({"date": d, "orders": filtered})

    # 4) Label the OI Lab Auto Trade's orders. Its buys are tagged OIB<id>, but the sells its
    #    GTTs fire reach Zerodha with no tag — match those by order id. Display only; on any
    #    failure the history is returned exactly as before.
    try:
        from research.oi_autotrade.engine import order_tags
        auto = order_tags(db, user_id)
        if auto:
            for day in history:
                for o in day.get("orders") or []:
                    t = auto.get(str(o.get("order_id") or ""))
                    if t and not str(o.get("tag") or "").upper().startswith("OI"):
                        o["tag"] = t
    except Exception as e:
        logger.debug(f"history: oi autotrade labels skipped (non-fatal): {e}")

    # Final sort: days newest-first, orders within each day earliest-first (so
    # entry → exit reads naturally even when both are synthesized).
    for day in history:
        orders = day.get("orders") or []
        orders.sort(key=lambda o: o.get("time") or "")
        day["orders"] = orders
    history.sort(key=lambda d: d.get("date", ""), reverse=True)
    return history


@router.post("/history/snapshot")
async def save_order_snapshot(user_id: int = Depends(login_required), db: Session = Depends(get_db)):
    """Save today's orders from Zerodha to DB history (call at end of day)."""
    try:
        broker = get_user_broker(db, user_id)
        raw_orders = broker.get_orders()
    except Exception as e:
        return {"status": "error", "message": str(e)}

    if not raw_orders:
        return {"status": "no_orders", "message": "No orders to save"}

    today_str = datetime.now().strftime("%Y-%m-%d")
    today_orders = [_normalize_order(o) for o in raw_orders]
    _persist_orders_to_db(db, user_id, today_str, today_orders)
    # Keep JSON snapshot too for backward compatibility / local dev
    _save_order_snapshot_legacy(today_str, today_orders)
    return {"status": "saved", "date": today_str, "order_count": len(today_orders)}


def _normalize_order(o: dict) -> dict:
    """Coerce a raw Kite order into the JSON shape the frontend expects."""
    raw_ts = o.get("order_timestamp") or o.get("exchange_timestamp") or ""
    if isinstance(raw_ts, datetime):
        time_str = raw_ts.strftime("%Y-%m-%d %H:%M:%S")
    else:
        time_str = str(raw_ts)
    return {
        "time": time_str,
        "_raw_time": raw_ts,  # kept for DB persistence; stripped before frontend if needed
        "tradingsymbol": o.get("tradingsymbol", ""),
        "exchange": o.get("exchange", "NFO"),
        "transaction_type": o.get("transaction_type", ""),
        "quantity": int(o.get("quantity", 0) or 0),
        "average_price": float(o.get("average_price", 0) or 0),
        "price": float(o.get("price", 0) or 0),
        "status": o.get("status", ""),
        "order_id": str(o.get("order_id", "")),
        "tag": o.get("tag", ""),
        "order_type": o.get("order_type", ""),
        "product": o.get("product", ""),
    }


def _parse_order_time(t) -> Optional[datetime]:
    """Robustly coerce a kite order timestamp (datetime or string) into a
    naive `datetime`. Kite typically returns a `datetime` object, but the
    JSON snapshots store it as a string, so both paths must work.
    """
    if not t:
        return None
    if isinstance(t, datetime):
        return t
    s = str(t).strip()
    if not s:
        return None
    # Drop any trailing timezone designator that strptime can't handle
    if s.endswith("Z"):
        s = s[:-1]
    for fmt in (
        "%Y-%m-%d %H:%M:%S.%f",
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%dT%H:%M:%S.%f",
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%d",
    ):
        try:
            return datetime.strptime(s, fmt)
        except (ValueError, TypeError):
            continue
    return None


def _persist_orders_to_db(db: Session, user_id: int, date_str: str, orders: list):
    """Upsert orders into `order_history` keyed by (user_id, order_date, order_id).

    IMPORTANT: ``order_date`` is derived **per order** from the broker's
    ``order_timestamp`` so an order placed yesterday but still echoed in
    today's orderbook (Kite often returns the prior trading day's tail)
    is filed under its TRUE date — not the server's ``datetime.now()``.

    The ``date_str`` argument is now only used as a fallback when an order
    has no parseable timestamp.
    """
    if not orders:
        return
    try:
        fallback_date = datetime.strptime(date_str, "%Y-%m-%d").date()
    except ValueError:
        fallback_date = date.today()

    # Pre-fetch existing rows for this user across ALL dates touched in
    # this batch so we can update in place. We can't pre-filter by date
    # any more since each order may belong to a different one.
    order_ids = [str(o.get("order_id") or "") for o in orders if o.get("order_id")]
    existing: dict[str, OrderHistory] = {}
    if order_ids:
        for row in db.execute(
            select(OrderHistory).where(
                OrderHistory.user_id == user_id,
                OrderHistory.order_id.in_(order_ids),
            )
        ).scalars().all():
            if row.order_id:
                existing[row.order_id] = row

    for o in orders:
        oid = o.get("order_id") or ""
        if not oid:
            continue
        # Prefer the raw kite datetime object (fed in via _normalize_order)
        # over the pre-formatted string for accurate persistence.
        order_time_dt = _parse_order_time(o.get("_raw_time") or o.get("time"))
        order_date = order_time_dt.date() if order_time_dt else fallback_date
        row = existing.get(oid)
        if row is None:
            row = OrderHistory(
                user_id=user_id,
                order_date=order_date,
                order_time=order_time_dt,
                tradingsymbol=o.get("tradingsymbol", ""),
                exchange=o.get("exchange", "NFO"),
                transaction_type=o.get("transaction_type", ""),
                quantity=int(o.get("quantity", 0) or 0),
                price=o.get("price") or 0,
                average_price=o.get("average_price") or 0,
                status=o.get("status", ""),
                order_id=oid,
                tag=o.get("tag", ""),
                order_type=o.get("order_type", ""),
                product=o.get("product", ""),
                extra={},
            )
            db.add(row)
        else:
            # Refresh mutable fields (status / fill price)
            row.status = o.get("status", row.status)
            row.average_price = o.get("average_price") or row.average_price
            row.price = o.get("price") or row.price
            row.quantity = int(o.get("quantity", row.quantity) or row.quantity)
            if order_time_dt:
                row.order_time = order_time_dt
                # Heal historical rows that were previously bucketed under
                # the wrong date by re-anchoring to the true timestamp date.
                if row.order_date != order_date:
                    row.order_date = order_date
    try:
        db.commit()
    except Exception as e:
        db.rollback()
        logger.error(f"Failed to persist orders to DB: {e}")


def _heal_order_dates(db: Session, user_id: int) -> int:
    """One-time-style sweep: re-anchor any row whose ``order_date`` does
    not match the date portion of its ``order_time``.

    The earlier persistence code bucketed every order under
    ``datetime.now().date()`` regardless of the broker timestamp, which
    caused yesterday's orderbook tail to appear under "Today". Once a
    row is mis-bucketed it never comes back through Kite's
    ``get_orders()`` feed (Kite only returns today's tail), so the
    upsert path can't heal it. This sweep fixes them directly.
    """
    rows = db.execute(
        select(OrderHistory).where(OrderHistory.user_id == user_id)
    ).scalars().all()
    fixed = 0
    for r in rows:
        if r.order_time and r.order_date and r.order_time.date() != r.order_date:
            r.order_date = r.order_time.date()
            fixed += 1
    if fixed:
        try:
            db.commit()
            logger.info(f"order_history heal: re-anchored {fixed} rows for user {user_id}")
        except Exception as exc:
            db.rollback()
            logger.error(f"order_history heal commit failed: {exc}")
    return fixed


def _heal_stale_open_orders(db: Session, user_id: int) -> int:
    """Mark pre-today OPEN / TRIGGER-PENDING orders as EXPIRED.

    Zerodha auto-cancels any unfilled regular-session order at session
    close (3:30 PM IST). Because Kite's ``orders()`` API only returns
    today's orderbook, an order that was OPEN yesterday and never got
    filled is never re-fed to our upsert path — it stays OPEN forever
    in the DB. That's misleading on Trade History (and downright
    dangerous when reasoning about risk). This sweep heals it.
    """
    stale_statuses = {
        "OPEN", "TRIGGER PENDING",
        "MODIFY PENDING", "MODIFY VALIDATION PENDING",
        "PUT ORDER REQ RECEIVED", "VALIDATION PENDING",
    }
    today = date.today()
    rows = db.execute(
        select(OrderHistory).where(
            OrderHistory.user_id == user_id,
            OrderHistory.order_date < today,
        )
    ).scalars().all()
    fixed = 0
    for r in rows:
        if (r.status or "").upper() in stale_statuses:
            r.status = "EXPIRED"
            fixed += 1
    if fixed:
        try:
            db.commit()
            logger.info(
                f"order_history heal: marked {fixed} stale OPEN order(s) "
                f"as EXPIRED for user {user_id}"
            )
        except Exception as exc:
            db.rollback()
            logger.error(f"stale-open heal commit failed: {exc}")
    return fixed


def _load_order_history_from_db(db: Session, user_id: int) -> list:
    """Return [{date, orders: [...]}] grouped by order_date for this user."""
    # Heal any historical mis-bucketed rows before grouping.
    _heal_order_dates(db, user_id)
    # Heal pre-today OPEN/PENDING rows (Kite auto-cancels at session close
    # but the update never comes back through our upsert path).
    _heal_stale_open_orders(db, user_id)

    rows = db.execute(
        select(OrderHistory)
        .where(OrderHistory.user_id == user_id)
        .order_by(OrderHistory.order_date.desc(), OrderHistory.order_time.asc())
    ).scalars().all()

    grouped: dict[str, list] = {}
    for r in rows:
        d = r.order_date.strftime("%Y-%m-%d") if r.order_date else ""
        if not d:
            continue
        grouped.setdefault(d, []).append({
            "time": r.order_time.strftime("%Y-%m-%d %H:%M:%S") if r.order_time else "",
            "tradingsymbol": r.tradingsymbol or "",
            "exchange": r.exchange or "NFO",
            "transaction_type": r.transaction_type or "",
            "quantity": int(r.quantity or 0),
            "price": float(r.price or 0),
            "average_price": float(r.average_price or 0),
            "status": r.status or "",
            "order_id": r.order_id or "",
            "tag": r.tag or "",
            "order_type": r.order_type or "",
            "product": r.product or "",
        })
    return [{"date": d, "orders": orders} for d, orders in grouped.items()]


def _upsert_oi_autotrade_into_history(db: Session, user_id: int) -> int:
    """Permanently persist every OI Auto Trade position as 1-2 rows in the
    ``order_history`` table. Idempotent — upserts keyed by ``order_id``.

    This REPLACES the old synthesize-on-read merger. Writing to the DB means:
      · once a position's entry/exit is in order_history, it STAYS there
      · Zerodha aging a row out of the orderbook cannot erase it
      · no stale 'OPEN' row can survive next to a real 'COMPLETE' one
      · the Trade History page reads one unified table — no dedup contortions

    For LIVE positions, we prefer the real broker ``order_id`` when present so
    the upsert collides-then-updates the row Zerodha already inserted; if the
    row isn't there, we insert a fresh one with the broker order_id.

    For PAPER positions, we use a stable synthetic id ``OIAT-P-<pos_id>-ENT/EXT``.

    Returns the number of rows inserted or updated.
    """
    try:
        from core.models import OIAutoPosition
    except Exception:
        return 0
    try:
        rows = db.execute(
            select(OIAutoPosition).where(OIAutoPosition.user_id == user_id)
        ).scalars().all()
    except Exception as exc:
        logger.debug(f"history: oi-autotrade read failed (non-fatal): {exc}")
        return 0
    if not rows:
        return 0

    # Pre-fetch any order_history rows we might collide with, keyed by order_id.
    ids_to_check: list[str] = []
    for p in rows:
        if p.entry_order_id:
            ids_to_check.append(str(p.entry_order_id))
        if p.exit_order_id:
            ids_to_check.append(str(p.exit_order_id))
        # Also seed synthetic IDs so repeat runs update the same row
        ids_to_check.append(f"OIAT-P-{p.id}-ENT")
        ids_to_check.append(f"OIAT-P-{p.id}-EXT")
    existing: dict[str, OrderHistory] = {}
    if ids_to_check:
        try:
            for r in db.execute(
                select(OrderHistory).where(
                    OrderHistory.user_id == user_id,
                    OrderHistory.order_id.in_(ids_to_check),
                )
            ).scalars().all():
                if r.order_id:
                    existing[r.order_id] = r
        except Exception as exc:
            logger.debug(f"history: oi-autotrade existing lookup failed (non-fatal): {exc}")

    upserts = 0
    for p in rows:
        mode = (p.mode or 'paper').lower()
        is_live = mode == 'live'
        tag_prefix = 'OIB' if is_live else 'OIBP'
        qty = int(p.qty or (int(p.lots or 1) * int(p.lot_size or 1)))
        symbol = p.tradingsymbol or ''
        exch = p.exchange or 'NFO'

        # ── Entry (BUY) ────────────────────────────────────────────
        entry_dt = p.entry_time or (p.updated_at if p.state in ('OPEN', 'CLOSED', 'EXIT_PENDING') else None)
        if entry_dt:
            buy_oid = (p.entry_order_id or f'OIAT-P-{p.id}-ENT')
            price = float(p.entry_price or 0)
            tag = (p.entry_tag or f'{tag_prefix}{p.id}')
            row = existing.get(buy_oid)
            if row is None:
                row = OrderHistory(
                    user_id=user_id,
                    order_date=entry_dt.date(),
                    order_time=entry_dt,
                    tradingsymbol=symbol,
                    exchange=exch,
                    transaction_type='BUY',
                    quantity=qty,
                    price=price,
                    average_price=price,
                    status='COMPLETE' if price > 0 else 'OPEN',
                    order_id=buy_oid,
                    tag=tag,
                    order_type='MARKET',
                    product='NRML',
                    extra={'source': 'oi_autotrade', 'mode': mode,
                           'position_id': p.id, 'index': p.index_key, 'side': p.side},
                )
                db.add(row)
                upserts += 1
            else:
                # Refresh price / status / tag so it always reflects the latest
                # known state of the position. Never move the date — the broker
                # orderbook row (if any) carries the authoritative date already.
                if price > 0 and (row.average_price or 0) == 0:
                    row.average_price = price
                    row.price = row.price or price
                if (row.status or '').upper() in ('', 'OPEN', 'PENDING') and price > 0:
                    row.status = 'COMPLETE'
                if not row.tag:
                    row.tag = tag
                if 'source' not in (row.extra or {}):
                    row.extra = {**(row.extra or {}), 'source': 'oi_autotrade',
                                 'mode': mode, 'position_id': p.id,
                                 'index': p.index_key, 'side': p.side}
                upserts += 1

        # ── Exit (SELL) ────────────────────────────────────────────
        if p.state == 'CLOSED' and (p.exit_time or p.exit_price):
            exit_dt = p.exit_time or p.updated_at
            if not exit_dt:
                continue
            sell_oid = (p.exit_order_id or f'OIAT-P-{p.id}-EXT')
            price = float(p.exit_price or 0)
            tag = p.exit_reason or 'TARGET'
            row = existing.get(sell_oid)
            if row is None:
                row = OrderHistory(
                    user_id=user_id,
                    order_date=exit_dt.date(),
                    order_time=exit_dt,
                    tradingsymbol=symbol,
                    exchange=exch,
                    transaction_type='SELL',
                    quantity=qty,
                    price=price,
                    average_price=price,
                    status='COMPLETE',
                    order_id=sell_oid,
                    tag=tag,
                    order_type='MARKET',
                    product='NRML',
                    extra={'source': 'oi_autotrade', 'mode': mode,
                           'position_id': p.id, 'index': p.index_key, 'side': p.side,
                           'exit_reason': p.exit_reason,
                           'realised_pnl': float(p.realised_pnl) if p.realised_pnl is not None else None},
                )
                db.add(row)
                upserts += 1
            else:
                if price > 0 and (row.average_price or 0) == 0:
                    row.average_price = price
                    row.price = row.price or price
                if (row.status or '').upper() in ('', 'OPEN', 'PENDING') and price > 0:
                    row.status = 'COMPLETE'
                if not row.tag or row.tag == row.order_id:
                    row.tag = tag
                if 'source' not in (row.extra or {}):
                    row.extra = {**(row.extra or {}), 'source': 'oi_autotrade',
                                 'mode': mode, 'position_id': p.id,
                                 'index': p.index_key, 'side': p.side,
                                 'exit_reason': p.exit_reason}
                upserts += 1
    try:
        db.commit()
    except Exception as e:
        db.rollback()
        logger.error(f"history: oi-autotrade upsert commit failed: {e}")
        return 0
    return upserts


def _load_order_history_legacy() -> list:
    """Legacy JSON file fallback (pre-DB data)."""
    if ORDER_HISTORY_FILE.exists():
        try:
            return json.loads(ORDER_HISTORY_FILE.read_text())
        except (json.JSONDecodeError, Exception):
            pass
    return []


def _save_order_snapshot_legacy(date_str: str, orders: list):
    """Save or replace a day's order snapshot in the legacy JSON file."""
    history = _load_order_history_legacy()
    history = [d for d in history if d.get("date") != date_str]
    history.append({"date": date_str, "orders": orders})
    history.sort(key=lambda d: d.get("date", ""), reverse=True)
    ORDER_HISTORY_FILE.parent.mkdir(parents=True, exist_ok=True)
    try:
        ORDER_HISTORY_FILE.write_text(json.dumps(history, indent=2, default=str))
    except Exception as e:
        logger.error(f"Failed to save legacy order history: {e}")


# Backward-compat alias used elsewhere in the codebase
def _load_order_history() -> list:
    return _load_order_history_legacy()


def _save_order_snapshot(date_str: str, orders: list):
    _save_order_snapshot_legacy(date_str, orders)


def _load_trade_history() -> list:
    if TRADE_HISTORY_FILE.exists():
        try:
            return json.loads(TRADE_HISTORY_FILE.read_text())
        except (json.JSONDecodeError, Exception):
            pass
    return []


def _append_trade_history(trade: dict):
    """Append a completed trade to persistent history file."""
    trades = _load_trade_history()
    trades.append(trade)
    TRADE_HISTORY_FILE.parent.mkdir(parents=True, exist_ok=True)
    try:
        TRADE_HISTORY_FILE.write_text(json.dumps(trades, indent=2, default=str))
    except Exception as e:
        logger.error(f"Failed to save trade history: {e}")


def _save_backtest_result(result: dict):
    """Save backtest result to a JSON file."""
    bt_file = settings.DATA_DIR / "strategy_configs" / "strategy1_backtest_result.json"
    bt_file.parent.mkdir(parents=True, exist_ok=True)
    try:
        bt_file.write_text(json.dumps(result, indent=2, default=str))
    except Exception as e:
        logger.error(f"Failed to save backtest result: {e}")


def _load_backtest_result() -> Optional[dict]:
    """Load the last saved backtest result from disk."""
    bt_file = settings.DATA_DIR / "strategy_configs" / "strategy1_backtest_result.json"
    if bt_file.exists():
        try:
            return json.loads(bt_file.read_text())
        except (json.JSONDecodeError, Exception):
            pass
    return None
