"""Equity Auto Trade — per-user configuration (stored in the StrategyConfig table).

Keeps config shape stable, validates on save. Defaults are tuned for a conservative
intraday desk: ₹20,000 per trade, +1% target, −0.5% stop, +35 score to enter, exit
if score drops back under +12 or at 15:15 EOD square-off.
"""
from __future__ import annotations

from copy import deepcopy

from core.models import StrategyConfig

CONFIG_NAME = "equity_autotrade"

DEFAULT_CONFIG = {
    # global switch — when False, engine never opens a new position (manual exits still work)
    "running": True,

    # Capital & risk
    "capital_per_trade": 20000.0,
    "target_pct": 1.0,                 # +1.0 % → auto-exit at target
    "stop_pct": 0.5,                   # −0.5 % → auto-exit at stop
    "charges_per_trade": 40.0,         # rough estimate: brokerage + taxes per round-trip

    # Entry / exit signal thresholds (from the Equity X-Ray score)
    "entry_score": 35.0,               # BUY when score ≥ this on a confirmed tick
    "exit_score": 12.0,                # close when score drops back below this
    "max_signal_age_min": 2,           # ignore a score tick older than this many minutes

    # Session controls
    "entry_from_min": 9 * 60 + 20,     # 09:20 — avoid opening-auction noise
    "entry_cutoff_min": 14 * 60 + 45,  # 14:45 — no fresh entries after this
    "squareoff_min": 15 * 60 + 15,     # 15:15 — mandatory EOD exit

    # Per-trade concurrency limits (cash — one open position per symbol is standard)
    "max_open_per_symbol": 1,
    "max_open_total": 10,              # safety cap across the whole watchlist

    # Zerodha product type for cash equity:
    #   MIS  — Margin Intraday Square-off (auto-closed by broker by ~15:20)
    #   CNC  — Cash and Carry (delivery, held overnight)
    # Per-stock live flag still lives in equity_auto_symbol_pref.
    "product": "MIS",
}


VALID_PRODUCTS = ("MIS", "CNC")


def load(db, user_id: int) -> dict:
    row = (db.query(StrategyConfig)
             .filter(StrategyConfig.user_id == user_id,
                     StrategyConfig.strategy_name == CONFIG_NAME).first())
    stored = (row.config or {}) if row else {}
    return {**deepcopy(DEFAULT_CONFIG), **(stored or {})}


def save(db, user_id: int, updates: dict) -> dict:
    cur = load(db, user_id)
    clean: dict = {}
    _num = lambda v: float(v) if v is not None else None
    _int = lambda v: int(v) if v is not None else None
    if "running" in updates:
        clean["running"] = bool(updates["running"])
    if "capital_per_trade" in updates:
        v = _num(updates["capital_per_trade"])
        if v is not None and 100 <= v <= 10_000_000:
            clean["capital_per_trade"] = round(v, 2)
    if "target_pct" in updates:
        v = _num(updates["target_pct"])
        if v is not None and 0.05 <= v <= 20:
            clean["target_pct"] = round(v, 2)
    if "stop_pct" in updates:
        v = _num(updates["stop_pct"])
        if v is not None and 0.05 <= v <= 20:
            clean["stop_pct"] = round(v, 2)
    if "charges_per_trade" in updates:
        v = _num(updates["charges_per_trade"])
        if v is not None and 0 <= v <= 10000:
            clean["charges_per_trade"] = round(v, 2)
    if "entry_score" in updates:
        v = _num(updates["entry_score"])
        if v is not None and 10 <= v <= 100:
            clean["entry_score"] = round(v, 1)
    if "exit_score" in updates:
        v = _num(updates["exit_score"])
        if v is not None and -100 <= v <= 100:
            clean["exit_score"] = round(v, 1)
    if "max_signal_age_min" in updates:
        v = _int(updates["max_signal_age_min"])
        if v is not None and 1 <= v <= 30:
            clean["max_signal_age_min"] = v
    if "entry_from_min" in updates:
        v = _int(updates["entry_from_min"])
        if v is not None and 9 * 60 <= v <= 15 * 60:
            clean["entry_from_min"] = v
    if "entry_cutoff_min" in updates:
        v = _int(updates["entry_cutoff_min"])
        if v is not None and 9 * 60 <= v <= 15 * 60 + 25:
            clean["entry_cutoff_min"] = v
    if "squareoff_min" in updates:
        v = _int(updates["squareoff_min"])
        if v is not None and 9 * 60 <= v <= 15 * 60 + 29:
            clean["squareoff_min"] = v
    if "max_open_per_symbol" in updates:
        v = _int(updates["max_open_per_symbol"])
        if v is not None and 1 <= v <= 5:
            clean["max_open_per_symbol"] = v
    if "max_open_total" in updates:
        v = _int(updates["max_open_total"])
        if v is not None and 1 <= v <= 50:
            clean["max_open_total"] = v
    if "product" in updates:
        p = str(updates["product"] or "").strip().upper()
        if p in VALID_PRODUCTS:
            clean["product"] = p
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
