"""
Anchored VWAP — user settings (per user, stored in strategy_configs).

Paper/live mode is PER INDEX — NIFTY can be paper while SENSEX is live, matching
how Scalper and Auto Trade behave. Mode is STICKY: starts paper, becomes live
only when the user flips it, and stays until flipped back. The engine never
changes a mode itself.
"""
from __future__ import annotations

from copy import deepcopy

from core.models import StrategyConfig

CONFIG_NAME = "anchored_vwap"
INDICES = ("NIFTY", "SENSEX", "BANKNIFTY")
MODES = ("paper", "live")
DIRECTIONS = ("both", "long", "short")

SESSION_OPEN = 9 * 60 + 15
LATEST_SQUAREOFF = 15 * 60 + 29


def _index_defaults() -> dict:
    return {
        "enabled": True,
        # paper | live — sticky. Starts paper for every index. Nothing in the
        # engine, backtest or settings-save path ever changes a mode by itself.
        "mode": "paper",
        "direction": "both",            # both | long | short
        "anchor_hour": 13,
        "anchor_minute": 0,
        "entry_threshold_bps": 5.0,
        "stop_pts": 40.0,
        "target_pts": 80.0,
        "max_hold_mins": 90,
        "max_trades_per_day": 2,
        "lots": 1,
        "cost_pts": 1.0,
        "slippage_pts": 0.5,
    }


DEFAULTS: dict = {
    "running": True,
    "indices": {k: _index_defaults() for k in INDICES},
    "entry_from": 9 * 60 + 20,
    "entry_cutoff": 15 * 60,
    "squareoff": 15 * 60 + 20,
}


def _num(v, what: str) -> float:
    try:
        f = float(v)
    except (TypeError, ValueError):
        raise ValueError(f"{what} must be a number") from None
    if f != f or f in (float("inf"), float("-inf")):
        raise ValueError(f"{what} must be a number")
    return f


def _minute(v, what: str, lo: int = SESSION_OPEN, hi: int = LATEST_SQUAREOFF) -> int:
    return max(lo, min(hi, int(_num(v, what))))


def _clean_index(key: str, v: dict) -> dict:
    v = dict(v or {})
    entry = {}
    if "enabled" in v:
        entry["enabled"] = bool(v["enabled"])
    if "mode" in v:
        m = str(v["mode"]).lower()
        if m not in MODES:
            raise ValueError(f"{key} mode must be paper or live")
        entry["mode"] = m
    if "direction" in v:
        d = str(v["direction"]).lower()
        if d not in DIRECTIONS:
            raise ValueError(f"{key} direction must be both, long or short")
        entry["direction"] = d
    if "anchor_hour" in v:
        h = int(_num(v["anchor_hour"], f"{key} anchor hour"))
        if not 9 <= h <= 15:
            raise ValueError(f"{key} anchor hour must be between 9 and 15")
        entry["anchor_hour"] = h
    if "anchor_minute" in v:
        m = int(_num(v["anchor_minute"], f"{key} anchor minute"))
        if m not in (0, 15, 30, 45):
            raise ValueError(f"{key} anchor minute must be 0, 15, 30 or 45")
        entry["anchor_minute"] = m
    for field, lo, hi in (("entry_threshold_bps", 0, 500),
                          ("stop_pts", 1, 10000),
                          ("target_pts", 1, 10000),
                          ("cost_pts", 0, 100),
                          ("slippage_pts", 0, 100)):
        if field in v:
            n = _num(v[field], f"{key} {field}")
            if not lo <= n <= hi:
                raise ValueError(f"{key} {field} must be between {lo} and {hi}")
            entry[field] = round(n, 2)
    if "max_hold_mins" in v:
        n = int(_num(v["max_hold_mins"], f"{key} max hold"))
        if not 1 <= n <= 375:
            raise ValueError(f"{key} max hold must be between 1 and 375 minutes")
        entry["max_hold_mins"] = n
    if "max_trades_per_day" in v:
        n = int(_num(v["max_trades_per_day"], f"{key} max trades/day"))
        if not 1 <= n <= 10:
            raise ValueError(f"{key} max trades/day must be between 1 and 10")
        entry["max_trades_per_day"] = n
    if "lots" in v:
        n = int(_num(v["lots"], f"{key} lots"))
        if not 1 <= n <= 50:
            raise ValueError(f"{key} lots must be between 1 and 50")
        entry["lots"] = n
    return entry


def clean(updates: dict | None, current: dict | None = None) -> dict:
    u = dict(updates or {})
    out: dict = {}
    if "running" in u:
        out["running"] = bool(u["running"])
    for k in ("entry_from", "entry_cutoff", "squareoff"):
        if k in u:
            out[k] = _minute(u[k], k)
    if "indices" in u:
        if not isinstance(u["indices"], dict):
            raise ValueError("indices must be an object")
        idx = {}
        for k, v in u["indices"].items():
            key = str(k).upper()
            if key not in INDICES:
                raise ValueError(f"index must be one of {', '.join(INDICES)}")
            idx[key] = _clean_index(key, v)
        out["indices"] = idx
    return out


def _merge(base: dict, upd: dict) -> dict:
    out = deepcopy(base)
    for k, v in upd.items():
        if k == "indices" and isinstance(v, dict):
            for ik, iv in v.items():
                cur = out["indices"].setdefault(ik, _index_defaults())
                for f, fv in (iv or {}).items():
                    cur[f] = fv
        else:
            out[k] = v
    return out


def load(db, user_id: int) -> dict:
    row = (db.query(StrategyConfig)
             .filter(StrategyConfig.user_id == user_id,
                     StrategyConfig.strategy_name == CONFIG_NAME).first())
    stored = (row.config or {}) if row else {}
    merged = _merge(DEFAULTS, stored)
    for k in INDICES:
        merged["indices"].setdefault(k, _index_defaults())
    return merged


def save(db, user_id: int, updates: dict) -> dict:
    current = load(db, user_id)
    cleaned = clean(updates, current)
    merged = _merge(current, cleaned)
    row = (db.query(StrategyConfig)
             .filter(StrategyConfig.user_id == user_id,
                     StrategyConfig.strategy_name == CONFIG_NAME).first())
    if row is None:
        db.add(StrategyConfig(user_id=user_id, strategy_name=CONFIG_NAME, config=merged))
    else:
        row.config = merged
    db.commit()
    return load(db, user_id)


def index_cfg(cfg: dict, index: str) -> dict:
    return {**_index_defaults(), **((cfg.get("indices") or {}).get(index) or {})}


def modes(cfg: dict) -> dict:
    return {k: (cfg.get("indices") or {}).get(k, {}).get("mode", "paper") for k in INDICES}
