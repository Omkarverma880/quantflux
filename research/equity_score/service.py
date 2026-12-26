"""
Equity X-Ray — the orchestrator.

One public entry point for the background loop: ``tick(db, user_id, broker)``.
It does the whole snapshot → score → persist dance for every enabled symbol in the
user's watchlist, using exactly ONE batched broker.get_quote call per refresh.

Also exposes:
    watchlist_get / watchlist_add / watchlist_remove / watchlist_toggle
    latest(user_id)              — latest score row per symbol for the dashboard
    history(user_id, symbol)     — per-minute score history for a mini chart
    config_get / config_save     — running flag + cadence, via StrategyConfig
"""
from __future__ import annotations

import threading
import time
from copy import deepcopy
from datetime import date, datetime, timedelta, timezone
from typing import Optional

from core.logger import get_logger
from core.models import StrategyConfig

from research.equity_score import components as COMP
from research.equity_score.history import CACHE as HISTORY, NIFTY_TOKEN
from research.equity_score.models import EquityScoreTick, EquityScoreWatchlist

logger = get_logger("research.equity_score.service")

CONFIG_NAME = "equity_score"
IST = timezone(timedelta(hours=5, minutes=30))

SESSION_OPEN_MIN = 9 * 60 + 15      # 09:15
SESSION_CLOSE_MIN = 15 * 60 + 30    # 15:30

DEFAULT_CONFIG = {
    "running": True,
    "cadence_s": 60,                # refresh every 60 seconds during market hours
    "after_close_cadence_s": 900,   # one tick every 15 minutes after close so delivery updates land
    "live_hours_only": False,       # allow EOD / weekend ticks (slow) so the dashboard is never blank
    "watchlist_locked": False,      # when True, Add/Remove/Toggle on the watchlist is refused
    "watchlist_lock_pin_hash": "",  # SHA-256 of the user's PIN, set when they first lock
}


# ── watchlist lock (PIN-protected, server-side enforced) ─────────────
import hashlib as _hashlib

_PIN_SALT = "quantflux-equity-score-v1"


def _hash_pin(pin: str) -> str:
    """Hash the PIN with a static salt. A 4-digit PIN doesn't benefit much from
    bcrypt — the search space is only 10,000 — but hashing still prevents the PIN
    from being readable by anyone who can see the raw config row."""
    return _hashlib.sha256(f"{_PIN_SALT}:{pin}".encode("utf-8")).hexdigest()


class WatchlistLocked(Exception):
    """Raised by mutation helpers when the watchlist is PIN-locked."""
    pass


def _ensure_unlocked(cfg: dict) -> None:
    if cfg.get("watchlist_locked"):
        raise WatchlistLocked(
            "Watchlist is locked. Unlock with your PIN before making changes.")


def lock_watchlist(db, user_id: int, pin: str) -> dict:
    """Set lock = True. First call also stores the PIN hash; subsequent calls
    verify that the same PIN was given, so a lock cannot be installed with a
    PIN that differs from the one already set."""
    pin = (pin or "").strip()
    if not pin or len(pin) < 3:
        raise ValueError("PIN must be at least 3 characters")
    cur = config_get(db, user_id)
    existing_hash = cur.get("watchlist_lock_pin_hash") or ""
    new_hash = _hash_pin(pin)
    # If a PIN was set before, the caller must use the same PIN to re-lock.
    if existing_hash and existing_hash != new_hash:
        raise ValueError("PIN does not match the one previously set. "
                         "Unlock with your old PIN and use change-pin to set a new one.")
    cur["watchlist_locked"] = True
    cur["watchlist_lock_pin_hash"] = new_hash
    row = (db.query(StrategyConfig)
             .filter(StrategyConfig.user_id == user_id,
                     StrategyConfig.strategy_name == CONFIG_NAME).first())
    if row is None:
        db.add(StrategyConfig(user_id=user_id, strategy_name=CONFIG_NAME, config=cur))
    else:
        row.config = cur
    db.commit()
    return _config_public(cur)


def unlock_watchlist(db, user_id: int, pin: str) -> dict:
    cur = config_get(db, user_id)
    if not cur.get("watchlist_locked"):
        return _config_public(cur)
    stored_hash = cur.get("watchlist_lock_pin_hash") or ""
    if not stored_hash or stored_hash != _hash_pin(pin or ""):
        raise ValueError("Wrong PIN")
    cur["watchlist_locked"] = False
    row = (db.query(StrategyConfig)
             .filter(StrategyConfig.user_id == user_id,
                     StrategyConfig.strategy_name == CONFIG_NAME).first())
    if row is not None:
        row.config = cur
        db.commit()
    return _config_public(cur)


def change_lock_pin(db, user_id: int, old_pin: str, new_pin: str) -> dict:
    new_pin = (new_pin or "").strip()
    if len(new_pin) < 3:
        raise ValueError("New PIN must be at least 3 characters")
    cur = config_get(db, user_id)
    stored_hash = cur.get("watchlist_lock_pin_hash") or ""
    if stored_hash and stored_hash != _hash_pin(old_pin or ""):
        raise ValueError("Old PIN is wrong")
    cur["watchlist_lock_pin_hash"] = _hash_pin(new_pin)
    row = (db.query(StrategyConfig)
             .filter(StrategyConfig.user_id == user_id,
                     StrategyConfig.strategy_name == CONFIG_NAME).first())
    if row is not None:
        row.config = cur
        db.commit()
    return _config_public(cur)


def _config_public(cfg: dict) -> dict:
    """Strip the PIN hash from any config dict handed to the UI."""
    out = {k: v for k, v in cfg.items() if k != "watchlist_lock_pin_hash"}
    out["has_lock_pin"] = bool(cfg.get("watchlist_lock_pin_hash"))
    return out


# ── IST helpers ──────────────────────────────────────────────────────
def now_ist() -> datetime:
    return datetime.now(IST).replace(tzinfo=None)


def is_market_open(now: Optional[datetime] = None) -> bool:
    now = now or now_ist()
    if now.weekday() >= 5:
        return False
    m = now.hour * 60 + now.minute
    return SESSION_OPEN_MIN <= m <= SESSION_CLOSE_MIN


def _is_trading_day(d) -> bool:
    """True if the Indian market trades on date ``d``. Uses the
    institutional_flow holiday calendar when available, falls back to a bare
    weekday check otherwise."""
    try:
        from research.institutional_flow import session as SESS
        return bool(SESS.is_trading_day(d))
    except Exception:
        return d.weekday() < 5


def _tape_write_slot(now: datetime) -> tuple[bool, int]:
    """Decide whether to persist a tape row this tick, and at what minute.

    * Market open (Mon–Fri 09:15–15:30 IST): stamp with the current wall minute.
      One row per minute per symbol — the actual intraday tape.
    * Trading day, after close: stamp 15:30 (SESSION_CLOSE_MIN). Subsequent
      evening ticks that bring in delivery data simply UPDATE that single EOD
      row (we rely on the (user, symbol, date, minute) unique constraint).
    * Non-trading day (weekend / holiday): return (False, 0) — the engine
      still computes a fresh snapshot (so the dashboard shows a live number)
      but no new row is written to the tape, which stays clean.
    """
    if is_market_open(now):
        return True, now.hour * 60 + now.minute
    if _is_trading_day(now.date()):
        return True, SESSION_CLOSE_MIN
    return False, 0


# ── config ───────────────────────────────────────────────────────────
def config_get(db, user_id: int) -> dict:
    row = (db.query(StrategyConfig)
             .filter(StrategyConfig.user_id == user_id,
                     StrategyConfig.strategy_name == CONFIG_NAME).first())
    stored = (row.config or {}) if row else {}
    return {**deepcopy(DEFAULT_CONFIG), **(stored or {})}


def config_save(db, user_id: int, updates: dict) -> dict:
    cur = config_get(db, user_id)
    clean: dict = {}
    if "running" in updates:
        clean["running"] = bool(updates["running"])
    if "cadence_s" in updates:
        try:
            n = int(updates["cadence_s"])
            clean["cadence_s"] = max(30, min(n, 600))
        except (TypeError, ValueError):
            pass
    if "after_close_cadence_s" in updates:
        try:
            n = int(updates["after_close_cadence_s"])
            clean["after_close_cadence_s"] = max(60, min(n, 3600))
        except (TypeError, ValueError):
            pass
    if "live_hours_only" in updates:
        clean["live_hours_only"] = bool(updates["live_hours_only"])
    merged = {**cur, **clean}
    row = (db.query(StrategyConfig)
             .filter(StrategyConfig.user_id == user_id,
                     StrategyConfig.strategy_name == CONFIG_NAME).first())
    if row is None:
        db.add(StrategyConfig(user_id=user_id, strategy_name=CONFIG_NAME, config=merged))
    else:
        row.config = merged
    db.commit()
    return merged


# ── watchlist ────────────────────────────────────────────────────────
def watchlist_get(db, user_id: int) -> list[dict]:
    rows = (db.query(EquityScoreWatchlist)
              .filter(EquityScoreWatchlist.user_id == user_id)
              .order_by(EquityScoreWatchlist.created_at.asc()).all())
    return [{"id": r.id, "symbol": r.symbol, "exchange": r.exchange,
             "display_name": r.display_name, "enabled": r.enabled,
             "created_at": r.created_at.isoformat() if r.created_at else None}
            for r in rows]


def watchlist_add(db, user_id: int, symbol: str, exchange: str = "NSE",
                  display_name: Optional[str] = None) -> dict:
    _ensure_unlocked(config_get(db, user_id))
    sym = (symbol or "").strip().upper()
    if not sym:
        raise ValueError("Symbol is required")
    exch = (exchange or "NSE").strip().upper()
    existing = (db.query(EquityScoreWatchlist)
                  .filter(EquityScoreWatchlist.user_id == user_id,
                          EquityScoreWatchlist.symbol == sym,
                          EquityScoreWatchlist.exchange == exch).first())
    if existing is not None:
        existing.enabled = True
        if display_name:
            existing.display_name = display_name
        db.commit()
        return {"id": existing.id, "symbol": existing.symbol, "exchange": existing.exchange,
                "display_name": existing.display_name, "enabled": existing.enabled,
                "created_at": existing.created_at.isoformat() if existing.created_at else None}
    row = EquityScoreWatchlist(user_id=user_id, symbol=sym, exchange=exch,
                               display_name=display_name, enabled=True)
    db.add(row)
    db.commit()
    return {"id": row.id, "symbol": row.symbol, "exchange": row.exchange,
            "display_name": row.display_name, "enabled": row.enabled,
            "created_at": row.created_at.isoformat() if row.created_at else None}


def watchlist_remove(db, user_id: int, entry_id: int) -> bool:
    _ensure_unlocked(config_get(db, user_id))
    row = (db.query(EquityScoreWatchlist)
             .filter(EquityScoreWatchlist.id == entry_id,
                     EquityScoreWatchlist.user_id == user_id).first())
    if row is None:
        return False
    db.delete(row)
    db.commit()
    return True


def watchlist_toggle(db, user_id: int, entry_id: int, enabled: bool) -> Optional[dict]:
    _ensure_unlocked(config_get(db, user_id))
    row = (db.query(EquityScoreWatchlist)
             .filter(EquityScoreWatchlist.id == entry_id,
                     EquityScoreWatchlist.user_id == user_id).first())
    if row is None:
        return None
    row.enabled = bool(enabled)
    db.commit()
    return {"id": row.id, "symbol": row.symbol, "exchange": row.exchange,
            "display_name": row.display_name, "enabled": row.enabled}


# ── reads ────────────────────────────────────────────────────────────
def latest(db, user_id: int) -> dict:
    """Latest score row per symbol on this user's watchlist.

    On a trading day with ticks, returns today's most recent. On a holiday / weekend
    / before the first tick, falls back to each symbol's most recent score ever —
    clearly stamped with its trading_date so the UI can show "as of DD Mon" rather
    than empty rows.
    """
    today = now_ist().date()
    wl = watchlist_get(db, user_id)
    # Query ticks for EVERY symbol on the watchlist, whether enabled or paused.
    # Paused symbols still accumulate tape in the background; the UI simply
    # renders them in a muted "paused" state.
    symbols = [w["symbol"] for w in wl]
    if not symbols:
        return {"status": "ok", "trading_date": today.isoformat(),
                "market_open": is_market_open(), "rows": []}
    # Per-symbol most-recent across ALL dates. Equivalent to a window function via
    # two passes in Python — the watchlist is small (<= ~500) so this is cheap.
    rows = (db.query(EquityScoreTick)
              .filter(EquityScoreTick.user_id == user_id,
                      EquityScoreTick.symbol.in_(symbols))
              .order_by(EquityScoreTick.symbol.asc(),
                        EquityScoreTick.trading_date.desc(),
                        EquityScoreTick.minute.desc()).all())
    by_sym: dict[str, dict] = {}
    # Track the latest row + the first row that's ≥10 minutes older on the
    # same trading date, so we can compute score velocity (Δ last 10 min).
    latest_by_sym: dict[str, EquityScoreTick] = {}
    prev10_by_sym: dict[str, EquityScoreTick] = {}
    for r in rows:
        if r.symbol not in latest_by_sym:
            latest_by_sym[r.symbol] = r
        elif r.symbol not in prev10_by_sym:
            cur = latest_by_sym[r.symbol]
            if (r.trading_date == cur.trading_date
                    and r.score is not None
                    and cur.minute is not None and r.minute is not None
                    and (cur.minute - r.minute) >= 10):
                prev10_by_sym[r.symbol] = r
    for r in rows:
        if r.symbol in by_sym:
            continue
        d = _row_to_dict(r)
        p10 = prev10_by_sym.get(r.symbol)
        if p10 is not None and r.score is not None and p10.score is not None:
            d["score_delta_10m"] = round(float(r.score) - float(p10.score), 1)
        else:
            d["score_delta_10m"] = None
        by_sym[r.symbol] = d
    out = []
    for w in wl:
        if w["symbol"] in by_sym:
            row = by_sym[w["symbol"]]
            is_stale = row.get("trading_date") != today.isoformat()
            out.append({**row, "display_name": w["display_name"],
                        "enabled": w["enabled"], "stale": is_stale})
        else:
            out.append({"symbol": w["symbol"], "exchange": w["exchange"],
                        "display_name": w["display_name"], "enabled": w["enabled"],
                        "score": None, "label": "Unavailable", "last_price": None,
                        "day_change_pct": None, "minute": None,
                        "trading_date": today.isoformat(), "components": [],
                        "stale": False})
    return {"status": "ok", "trading_date": today.isoformat(),
            "market_open": is_market_open(), "rows": out}


def history(db, user_id: int, symbol: str, day: Optional[date] = None) -> dict:
    day = day or now_ist().date()
    rows = (db.query(EquityScoreTick)
              .filter(EquityScoreTick.user_id == user_id,
                      EquityScoreTick.symbol == symbol.upper(),
                      EquityScoreTick.trading_date == day)
              .order_by(EquityScoreTick.minute.asc()).all())
    return {"status": "ok", "symbol": symbol.upper(),
            "trading_date": day.isoformat(),
            "rows": [_row_to_dict(r) for r in rows]}


# ── stock_details cache ──────────────────────────────────────────────
# Prev-day OHLC / VWAP / volume don't change through the trading day, so we
# cache them keyed by (symbol, exchange, today's date). First modal open of
# the day fetches; every later open in the same session is ~zero-cost. Today's
# live quote (LTP, session VWAP) is deliberately NOT cached — that part must
# stay fresh. Cache is trimmed to keep only yesterday's and today's entries.
_details_prev_cache: dict[tuple[str, str, date], dict] = {}
_details_cache_lock = threading.Lock()


def _cache_get_prev(sym: str, exch: str, day: date) -> Optional[dict]:
    with _details_cache_lock:
        return _details_prev_cache.get((sym, exch, day))


def _cache_put_prev(sym: str, exch: str, day: date, payload: dict) -> None:
    with _details_cache_lock:
        _details_prev_cache[(sym, exch, day)] = dict(payload)
        # Prune — keep only today's and yesterday's entries so the dict
        # never grows unbounded.
        keep_days = {day, day - timedelta(days=1)}
        stale = [k for k in _details_prev_cache if k[2] not in keep_days]
        for k in stale:
            _details_prev_cache.pop(k, None)


def stock_details(db, user_id: int, broker, symbol: str,
                  exchange: str = "NSE") -> dict:
    """Live quote snapshot + previous-day context for the X-Ray modal.

    Shape:
        {today: {open, high, low, prev_close, vwap, last_price, volume},
         prev_day: {open, high, low, close, vwap, volume, date},
         avg_volume_20d: float}

    Previous-day VWAP uses the typical price (H+L+C)/3 — a cheap and
    well-understood proxy. Labelled honestly on the UI.

    Caching:
      * ``prev_day`` and ``avg_volume_20d`` are cached per-(symbol, exch, date)
        for the whole session — fetched once, served instantly thereafter.
      * ``today`` (live quote) is always a fresh broker call.
    """
    sym = (symbol or "").strip().upper()
    exch = (exchange or "NSE").strip().upper()
    today = now_ist().date()
    out = {
        "symbol": sym, "exchange": exch,
        "today": {"open": None, "high": None, "low": None, "prev_close": None,
                  "vwap": None, "last_price": None, "volume": None},
        "prev_day": {"open": None, "high": None, "low": None, "close": None,
                     "vwap": None, "volume": None, "date": None},
        "avg_volume_20d": None,
        "prev_cached": False,
    }
    if broker is None:
        return out

    def _num(v):
        try:
            return float(v) if v is not None else None
        except (TypeError, ValueError):
            return None

    # ── TODAY: always fresh ─────────────────────────────────────────
    key = f"{exch}:{sym}"
    try:
        q = broker.get_quote([key]) or {}
        qrow = q.get(key) or {}
        ohlc = qrow.get("ohlc") or {}
        out["today"]["open"] = _num(ohlc.get("open"))
        out["today"]["high"] = _num(ohlc.get("high"))
        out["today"]["low"] = _num(ohlc.get("low"))
        out["today"]["prev_close"] = _num(ohlc.get("close"))
        out["today"]["last_price"] = _num(qrow.get("last_price"))
        out["today"]["volume"] = _num(qrow.get("volume"))
        out["today"]["vwap"] = _num(qrow.get("average_price"))
    except Exception as exc:
        logger.debug("stock_details quote failed for %s: %s", sym, exc)

    # ── PREV DAY + avg vol: cached per-(sym, exch, day) ─────────────
    cached = _cache_get_prev(sym, exch, today)
    if cached is not None:
        out["prev_day"] = dict(cached["prev_day"])
        out["avg_volume_20d"] = cached.get("avg_volume_20d")
        out["prev_cached"] = True
        return out

    try:
        from research.equity_score.history import CACHE as HISTORY
        tok = HISTORY.token(broker, exch, sym)
        if tok:
            bars = broker.get_historical_data(
                tok, today - timedelta(days=15), today - timedelta(days=1),
                "day", oi=False) or []
            if bars:
                last = bars[-1]
                d = last.get("date")
                out["prev_day"]["date"] = str(d)[:10] if d else None
                out["prev_day"]["open"] = _num(last.get("open"))
                out["prev_day"]["high"] = _num(last.get("high"))
                out["prev_day"]["low"] = _num(last.get("low"))
                out["prev_day"]["close"] = _num(last.get("close"))
                out["prev_day"]["volume"] = _num(last.get("volume"))
                hi, lo, cl = (out["prev_day"]["high"], out["prev_day"]["low"],
                              out["prev_day"]["close"])
                if hi and lo and cl:
                    out["prev_day"]["vwap"] = round((hi + lo + cl) / 3.0, 2)
        daily = HISTORY.get(broker, exch, sym, today)
        out["avg_volume_20d"] = daily.get("avg_volume_20d")
    except Exception as exc:
        logger.debug("stock_details history failed for %s: %s", sym, exc)

    # Only store in cache if we actually got prev-day data — avoid caching
    # a transient failure as a permanent blank.
    if any(out["prev_day"].get(k) is not None for k in ("open", "high", "low", "close")):
        _cache_put_prev(sym, exch, today, {
            "prev_day": dict(out["prev_day"]),
            "avg_volume_20d": out["avg_volume_20d"],
        })
    return out


def tape_session_stats(db, user_id: int, symbol: str,
                       day: Optional[date] = None) -> dict:
    """Headline metrics for a single session's tape — powers the Bias Tape view.

    score_now   last tick's score (end-of-session for past days, latest for today)
    opened_at   first tick's score
    high / low  per-session max / min
    average     time-weighted mean of present scores
    flips       count of zero-crossings (bullish ↔ bearish transitions)
    price_move  (last_price - first_price) / first_price × 100
    """
    day = day or now_ist().date()
    rows = (db.query(EquityScoreTick)
              .filter(EquityScoreTick.user_id == user_id,
                      EquityScoreTick.symbol == symbol.upper(),
                      EquityScoreTick.trading_date == day)
              .order_by(EquityScoreTick.minute.asc()).all())
    if not rows:
        return {"status": "ok", "symbol": symbol.upper(),
                "trading_date": day.isoformat(),
                "bars": 0, "stats": None}
    scores = [r.score for r in rows if r.score is not None]
    prices = [r.last_price for r in rows if r.last_price is not None]
    opened = next((r for r in rows if r.score is not None), None)
    closed = next((r for r in reversed(rows) if r.score is not None), None)
    high_r = max((r for r in rows if r.score is not None), key=lambda r: r.score, default=None)
    low_r = min((r for r in rows if r.score is not None), key=lambda r: r.score, default=None)
    flips = 0
    prev_sign = 0
    for s in scores:
        sign = 1 if s > 0 else -1 if s < 0 else 0
        if sign != 0 and prev_sign != 0 and sign != prev_sign:
            flips += 1
        if sign != 0:
            prev_sign = sign
    avg = round(sum(scores) / len(scores), 2) if scores else None
    price_move = None
    if len(prices) >= 2 and prices[0] not in (None, 0):
        price_move = round((prices[-1] - prices[0]) / prices[0] * 100.0, 2)
    def _mm(m):
        if m is None:
            return None
        return f"{m // 60:02d}:{m % 60:02d}"
    return {
        "status": "ok", "symbol": symbol.upper(),
        "trading_date": day.isoformat(),
        "bars": len(rows),
        "stats": {
            "score_now": closed.score if closed else None,
            "score_now_time": _mm(closed.minute) if closed else None,
            "score_now_label": closed.label if closed else None,
            "opened_at": opened.score if opened else None,
            "opened_at_time": _mm(opened.minute) if opened else None,
            "high": high_r.score if high_r else None,
            "high_time": _mm(high_r.minute) if high_r else None,
            "low": low_r.score if low_r else None,
            "low_time": _mm(low_r.minute) if low_r else None,
            "average": avg,
            "flips": flips,
            "price_move_pct": price_move,
            "last_price": closed.last_price if closed else None,
            "first_price": opened.last_price if opened else None,
        },
    }


def tape_dates(db, user_id: int, symbol: Optional[str] = None) -> list[str]:
    """Distinct trading dates we have tape for — optionally filtered by symbol.
    Used by the Tape viewer's date picker."""
    q = (db.query(EquityScoreTick.trading_date)
           .filter(EquityScoreTick.user_id == user_id))
    if symbol:
        q = q.filter(EquityScoreTick.symbol == symbol.upper())
    rows = q.distinct().order_by(EquityScoreTick.trading_date.desc()).limit(365).all()
    return [r[0].isoformat() for r in rows if r[0]]


def tape_clear(db, user_id: int, symbol: Optional[str] = None,
               before_date: Optional[date] = None) -> int:
    """Delete bias-tape rows for this user. Returns rows deleted.

    By default: wipes EVERY tick for the user (a full reset — matches the OI Lab
    bias-tape "clear" semantics). Pass ``symbol`` to limit to one name,
    ``before_date`` to keep recent and drop older.
    """
    q = db.query(EquityScoreTick).filter(EquityScoreTick.user_id == user_id)
    if symbol:
        q = q.filter(EquityScoreTick.symbol == symbol.upper())
    if before_date is not None:
        q = q.filter(EquityScoreTick.trading_date < before_date)
    n = q.delete(synchronize_session=False)
    db.commit()
    return int(n or 0)


def tape_series(db, user_id: int, symbol: str,
                date_from: Optional[date] = None,
                date_to: Optional[date] = None,
                timeframe_min: int = 1) -> dict:
    """Downsampled score series for a symbol over a date range.

    ``timeframe_min`` 1 returns every tick; anything bigger buckets by that many
    minutes using the LAST tick in each bucket (same convention as OI Lab bias
    tape). Used by the Tape viewer's chart.
    """
    tf = max(1, min(int(timeframe_min or 1), 60))
    q = (db.query(EquityScoreTick)
           .filter(EquityScoreTick.user_id == user_id,
                   EquityScoreTick.symbol == symbol.upper()))
    if date_from:
        q = q.filter(EquityScoreTick.trading_date >= date_from)
    if date_to:
        q = q.filter(EquityScoreTick.trading_date <= date_to)
    rows = q.order_by(EquityScoreTick.trading_date.asc(),
                      EquityScoreTick.minute.asc()).all()
    if tf == 1:
        bars = [_row_to_dict(r) for r in rows]
    else:
        # bucket by (trading_date, minute // tf * tf) — keep the LAST tick's values
        buckets: dict[tuple, EquityScoreTick] = {}
        for r in rows:
            key = (r.trading_date, (r.minute // tf) * tf)
            buckets[key] = r
        bars = [_row_to_dict(v) for _, v in sorted(buckets.items())]
    return {"status": "ok", "symbol": symbol.upper(),
            "timeframe_min": tf,
            "date_from": date_from.isoformat() if date_from else None,
            "date_to": date_to.isoformat() if date_to else None,
            "bars": bars, "count": len(bars)}


def tape_export_csv(db, user_id: int, symbol: Optional[str] = None,
                    symbols: Optional[list[str]] = None,
                    date_from: Optional[date] = None,
                    date_to: Optional[date] = None) -> str:
    """Return the tape as a CSV string.

    Filtering rules (most specific wins):
      * ``symbols`` (a list) — only those symbols.
      * ``symbol`` (a single) — just that one.
      * neither — every symbol.
    """
    import csv
    import io
    q = db.query(EquityScoreTick).filter(EquityScoreTick.user_id == user_id)
    syms = None
    if symbols:
        syms = [s.strip().upper() for s in symbols if s and s.strip()]
    elif symbol:
        syms = [symbol.strip().upper()]
    if syms:
        q = q.filter(EquityScoreTick.symbol.in_(syms))
    if date_from:
        q = q.filter(EquityScoreTick.trading_date >= date_from)
    if date_to:
        q = q.filter(EquityScoreTick.trading_date <= date_to)
    rows = q.order_by(EquityScoreTick.trading_date.asc(),
                      EquityScoreTick.symbol.asc(),
                      EquityScoreTick.minute.asc()).all()
    buf = io.StringIO()
    fieldnames = ["date", "time", "symbol", "exchange", "score", "label",
                  "last_price", "day_change_pct",
                  "delivery_surge", "institutional_footprint", "rvol",
                  "trend_stack", "alpha_vs_nifty", "range_position",
                  "orderbook_imbalance"]
    w = csv.DictWriter(buf, fieldnames=fieldnames)
    w.writeheader()
    for r in rows:
        comp_by_name = {c.get("name"): c for c in (r.components or [])
                        if isinstance(c, dict)}
        def _cv(name):
            c = comp_by_name.get(name)
            if not c or c.get("skipped"):
                return ""
            v = c.get("value")
            return "" if v is None else f"{v:.4f}"
        w.writerow({
            "date": r.trading_date.isoformat() if r.trading_date else "",
            "time": f"{(r.minute or 0)//60:02d}:{(r.minute or 0)%60:02d}",
            "symbol": r.symbol, "exchange": r.exchange,
            "score": "" if r.score is None else f"{r.score:.2f}",
            "label": r.label or "",
            "last_price": "" if r.last_price is None else f"{r.last_price:.2f}",
            "day_change_pct": "" if r.day_change_pct is None else f"{r.day_change_pct:.2f}",
            "delivery_surge": _cv("delivery_surge"),
            "institutional_footprint": _cv("institutional_footprint"),
            "rvol": _cv("rvol"),
            "trend_stack": _cv("trend_stack"),
            "alpha_vs_nifty": _cv("alpha_vs_nifty"),
            "range_position": _cv("range_position"),
            "orderbook_imbalance": _cv("orderbook_imbalance"),
        })
    return buf.getvalue()


def tape_stats(db, user_id: int) -> dict:
    """How much tape we have — shown in the viewer for confidence."""
    from sqlalchemy import func
    row = (db.query(
                func.count(EquityScoreTick.id).label("n"),
                func.min(EquityScoreTick.trading_date).label("earliest"),
                func.max(EquityScoreTick.trading_date).label("latest"),
                func.count(func.distinct(EquityScoreTick.symbol)).label("symbols"),
           ).filter(EquityScoreTick.user_id == user_id).one())
    return {
        "ticks": int(row.n or 0),
        "symbols": int(row.symbols or 0),
        "earliest": row.earliest.isoformat() if row.earliest else None,
        "latest": row.latest.isoformat() if row.latest else None,
    }


# ── symbol search (for autocomplete) ─────────────────────────────────
_instruments_cache: dict[str, tuple[float, list]] = {}
_INST_TTL_S = 6 * 3600.0


def search_symbols(broker, query: str, exchange: str = "NSE", limit: int = 15) -> list[dict]:
    """Return instruments matching the query by tradingsymbol OR company name.

    Broker-dump cached per-exchange for 6 hours. Case-insensitive prefix match on
    tradingsymbol gets top priority; substring match on name fills the rest.
    """
    exch = (exchange or "NSE").strip().upper()
    q = (query or "").strip().upper()
    if not q or broker is None:
        return []
    import time as _t
    now = _t.time()
    hit = _instruments_cache.get(exch)
    insts: list[dict]
    if hit and (now - hit[0]) < _INST_TTL_S:
        insts = hit[1]
    else:
        try:
            raw = broker.get_instruments(exch) or []
        except Exception as exc:
            logger.debug("get_instruments(%s) failed: %s", exch, exc)
            return []
        # Only cash-equity / BSE equivalents — skip F&O / currency / commodity rows
        insts = [
            {"tradingsymbol": (i.get("tradingsymbol") or "").upper(),
             "name": (i.get("name") or "").strip(),
             "exchange": i.get("exchange") or exch,
             "token": int(i.get("instrument_token") or 0),
             "lot_size": i.get("lot_size") or 1,
             "segment": i.get("segment") or ""}
            for i in raw
            if (i.get("segment") or "").upper() in ("NSE", "BSE")
               and (i.get("instrument_type") or "").upper() in ("EQ", "")
        ]
        _instruments_cache[exch] = (now, insts)

    # Prefix matches first, then name substring matches
    prefix = [i for i in insts if i["tradingsymbol"].startswith(q)]
    rest = [i for i in insts if i not in prefix
                            and (q in i["tradingsymbol"] or q in i["name"].upper())]
    out = (prefix + rest)[:max(1, min(limit, 40))]
    return out


def _row_to_dict(r: EquityScoreTick) -> dict:
    return {
        "symbol": r.symbol, "exchange": r.exchange,
        "trading_date": r.trading_date.isoformat() if r.trading_date else None,
        "minute": r.minute,
        "time": f"{(r.minute or 0) // 60:02d}:{(r.minute or 0) % 60:02d}",
        "score": r.score, "label": r.label,
        "last_price": r.last_price, "day_change_pct": r.day_change_pct,
        "components": r.components or [],
    }


# ── the tick itself ──────────────────────────────────────────────────
_last_user_minute: dict[int, int] = {}
_user_last_tick: dict[int, float] = {}
_tick_lock = threading.Lock()


def _institutional_labels() -> dict[str, str]:
    """Pull the current FII / MF raised vs cut labels per symbol from the
    institutional_flow cache. Returns {symbol_upper: "raised"|"cut"}. Empty if
    the lists aren't available — the footprint component then simply drops out."""
    out: dict[str, str] = {}
    try:
        from research.institutional_flow import sources as SRC
    except Exception:
        return out
    for kind in ("fii_bought", "fii_sold", "mf_bought", "mf_sold"):
        try:
            data = SRC.fetch_et_list(kind) if hasattr(SRC, "fetch_et_list") else None
        except Exception:
            data = None
        if not data or not data.get("available"):
            continue
        label = "raised" if kind.endswith("_bought") else "cut"
        for r in data.get("rows") or []:
            sym = (r.get("tradingsymbol") or r.get("symbol") or "").strip().upper()
            if sym and sym not in out:   # first mention wins — no flip-flopping
                out[sym] = label
    return out


def tick(db, user_id: int, broker) -> dict:
    """One refresh cycle. Rate-limited per user and per minute.

    Steps:
        1. Load config — exit if not running.
        2. Enforce cadence (default 60 s) and live-hours-only flag.
        3. One batched broker.get_quote for every enabled watchlist symbol + NIFTY.
        4. For each symbol: assemble snap, read daily cache (lazy fill), score, persist.
    """
    now = now_ist()
    cfg = config_get(db, user_id)
    if not cfg.get("running"):
        return {"ok": True, "status": "paused"}

    market_open = is_market_open(now)

    # Rate-limit — live cadence during market hours, slow cadence after close so
    # the dashboard still gets a fresh EOD read when delivery data updates in the
    # evening, without hammering the broker when nothing is changing.
    live_gap = float(cfg.get("cadence_s") or 60)
    slow_gap = float(cfg.get("after_close_cadence_s") or 900)
    gap = live_gap if market_open else slow_gap
    now_s = time.time()
    with _tick_lock:
        last = _user_last_tick.get(user_id, 0.0)
        if (now_s - last) < max(10.0, gap - 2.0):
            return {"ok": True, "status": "rate_limited"}
        _user_last_tick[user_id] = now_s

    # Legacy escape hatch: a user can still opt-in to "only run while the market is open"
    # (default is OFF — we want scores visible after close too).
    if cfg.get("live_hours_only", False) and not market_open:
        return {"ok": True, "status": "closed", "minute": now.hour * 60 + now.minute}

    # Score EVERY symbol on the watchlist — including ones the user has toggled
    # "paused" (eye-off). The enabled flag is a VIEW preference; data collection
    # continues in the background so the bias tape stays complete and the user
    # can re-enable any symbol without a gap.
    wl = watchlist_get(db, user_id)
    if not wl:
        return {"ok": True, "status": "empty_watchlist"}

    should_write, stamp_minute = _tape_write_slot(now)
    day = now.date()

    # one quote call for everyone + NIFTY
    instruments: list[str] = []
    for w in wl:
        instruments.append(f"{w['exchange']}:{w['symbol']}")
    nifty_key = "NSE:NIFTY 50"
    instruments.append(nifty_key)

    quotes = {}
    if broker is not None:
        try:
            quotes = broker.get_quote(instruments) or {}
        except Exception as exc:
            logger.debug("get_quote failed: %s", exc)
            quotes = {}

    nifty_q = quotes.get(nifty_key) or {}
    nifty_snap = _snap_from_quote(nifty_q)
    inst_labels = _institutional_labels()

    results = []
    saved = 0
    for w in wl:
        key = f"{w['exchange']}:{w['symbol']}"
        q = quotes.get(key) or {}
        snap = _snap_from_quote(q)
        daily = HISTORY.get(broker, w["exchange"], w["symbol"], day,
                            inst_label=inst_labels.get(w["symbol"].upper()))
        res = COMP.compute(snap, daily, nifty_snap, market_open=market_open)
        row_dict = {
            "symbol": w["symbol"], "exchange": w["exchange"],
            "score": res["score"], "label": res["label"],
            "last_price": snap.get("last_price"),
            "day_change_pct": snap.get("day_change_pct"),
            "minute": stamp_minute if should_write else (now.hour * 60 + now.minute),
            "components": res["components"],
        }
        results.append(row_dict)
        # Only persist when we're inside a legitimate tape slot:
        #   * market hours — stamp with the current minute (one row per minute)
        #   * after close on a trading day — stamp 15:30 (EOD slot, upsert)
        #   * weekend / holiday — skip the write entirely; the live view still
        #     shows fresh numbers via latest()'s fallback to prior sessions.
        # This keeps the tape to real session minutes (9:15–15:30) only and
        # prevents evening/night rows like 22:47 from accumulating.
        if should_write:
            try:
                _upsert_tick(db, user_id, w, day, stamp_minute, snap, res)
                saved += 1
            except Exception as exc:
                db.rollback()
                logger.debug("tick persist failed for %s: %s", w["symbol"], exc)

    with _tick_lock:
        _last_user_minute[user_id] = stamp_minute if should_write else (now.hour * 60 + now.minute)

    return {"ok": True, "status": "ticked",
            "minute": stamp_minute if should_write else (now.hour * 60 + now.minute),
            "tape_write": should_write,
            "saved": saved, "count": len(results), "results": results}


def _snap_from_quote(q: dict) -> dict:
    """Normalise a kite quote dict into the shape the components expect."""
    if not q:
        return {}
    ohlc = q.get("ohlc") or {}
    ltp = q.get("last_price")
    try:
        ltp = float(ltp) if ltp is not None else None
    except (TypeError, ValueError):
        ltp = None
    close_prev = ohlc.get("close")
    change_pct = None
    if ltp is not None and close_prev is not None and close_prev != 0:
        change_pct = round((ltp - float(close_prev)) / float(close_prev) * 100.0, 2)
    return {
        "last_price": ltp,
        "day_open": ohlc.get("open"),
        "day_high": ohlc.get("high"),
        "day_low": ohlc.get("low"),
        "day_prev_close": ohlc.get("close"),
        "volume": q.get("volume"),
        "day_change_pct": change_pct,
        "depth": q.get("depth") or {},
    }


def _upsert_tick(db, user_id: int, w: dict, day: date, minute: int,
                 snap: dict, res: dict) -> None:
    from sqlalchemy.exc import IntegrityError
    existing = (db.query(EquityScoreTick)
                  .filter(EquityScoreTick.user_id == user_id,
                          EquityScoreTick.symbol == w["symbol"],
                          EquityScoreTick.trading_date == day,
                          EquityScoreTick.minute == minute).first())
    if existing is not None:
        existing.score = res["score"]
        existing.label = res["label"]
        existing.last_price = snap.get("last_price")
        existing.day_change_pct = snap.get("day_change_pct")
        existing.components = res["components"]
        db.commit()
        return
    row = EquityScoreTick(
        user_id=user_id, symbol=w["symbol"], exchange=w["exchange"],
        trading_date=day, minute=minute,
        score=res["score"], label=res["label"],
        last_price=snap.get("last_price"),
        day_change_pct=snap.get("day_change_pct"),
        components=res["components"],
    )
    db.add(row)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()


# singleton for server.py
class _Engine:
    def tick(self, db, user_id: int, broker) -> dict:
        try:
            return tick(db, user_id, broker)
        except Exception as exc:
            logger.error("equity_score tick failed for user %s: %s", user_id, exc)
            try:
                db.rollback()
            except Exception:
                pass
            return {"ok": False, "error": str(exc)[:200]}


ENGINE = _Engine()
