"""
Scalper settings — per user, per index, all validated in one place.

PER INDEX (NIFTY, SENSEX, BANKNIFTY) — every rule is independent so one mood swing
on one index never touches another:

    enabled, allow_long, allow_short,
    entry_score_long, entry_score_short,
    exit_score_long, exit_score_short,
    confirm_candles,
    stop_loss {enabled, points},
    target {enabled, points},
    max_hold {unit, value}   — minutes | hours | days | expiry
    max_trades_per_day,
    max_open_positions,
    cost_points, slippage_points,
    entry_from, entry_cutoff, squareoff,
    reversal_mode   — exit_only | exit_and_reverse

The defaults are the research-candidate numbers from the user's prompt. They are a
research starting point, NOT claimed-optimal values.
"""
from __future__ import annotations

from copy import deepcopy

from core.models import StrategyConfig

CONFIG_NAME = "scalper"
INDICES = ("NIFTY", "SENSEX", "BANKNIFTY")
REVERSAL_MODES = ("exit_only", "exit_and_reverse")
HOLD_UNITS = ("minutes", "hours", "days", "expiry")
MODES = ("paper", "live")
# How far in the money each index may be bought. 0 is ATM. Matches the AutoTrade table.
ITM_POINTS = {"NIFTY": (0, 50, 100, 150, 200),
              "SENSEX": (0, 100, 200, 300),
              "BANKNIFTY": (0, 100, 200, 300)}

# Minute bounds for the IST session (09:15 open, 15:30 close).
SESSION_OPEN = 9 * 60 + 15
SESSION_CLOSE = 15 * 60 + 30
LATEST_SQUAREOFF = 15 * 60 + 29


def _index_defaults(index: str) -> dict:
    # From the master prompt: NIFTY / BANKNIFTY ±40 in / ±20 out, SENSEX ±45 in.
    entry_long = 40.0 if index != "SENSEX" else 45.0
    entry_short = -40.0 if index != "SENSEX" else -45.0
    exit_long = 20.0 if index == "NIFTY" else (35.0 if index == "BANKNIFTY" else 30.0)
    exit_short = -20.0 if index == "NIFTY" else (-35.0 if index == "BANKNIFTY" else -30.0)
    # SL/TGT off by default — they exit on the score, as per the master prompt.
    # NEW default unit is premium_pct so the numbers map directly to what the
    # user actually sees in the trade ledger (option premium). Legacy configs
    # loaded with a bare ``points`` field get migrated to ``index_pts`` so
    # live behaviour never silently changes.
    if index == "SENSEX":
        stop   = {"enabled": False, "unit": "premium_pct", "value": 30.0, "points": 30.0}
        target = {"enabled": False, "unit": "premium_pct", "value": 50.0, "points": 50.0}
    else:
        stop   = {"enabled": False, "unit": "premium_pct", "value": 30.0, "points": 30.0}
        target = {"enabled": False, "unit": "premium_pct", "value": 50.0, "points": 50.0}
    # NIFTY 20 min hold, SENSEX & BANKNIFTY 30 min — the user named these in the prompt.
    hold_val = 20 if index == "NIFTY" else 30
    return {
        "enabled": True,
        # paper | live. STICKY: a new index starts as paper, becomes live only when the user
        # switches that index, and stays live until the user switches it back. Nothing in
        # the engine, backtest, migration or settings-save path ever changes a mode — same
        # contract as the Auto Trade desk. Live is a persisted intent; live broker orders
        # are not wired in this version, and signals continue to execute as paper when
        # live is set, so nothing is ever silently sent to the broker.
        "mode": "paper",
        # Which strike is bought: 0 = ATM, N > 0 = ITM by N points (below the ATM for a
        # call, above for a put — same convention as the Auto Trade desk). Default is a
        # deep-ITM 200 pts: delta is near 1 there, so the option's price tracks the
        # underlying one-for-one, which is why index points are a reasonable proxy for
        # the option P&L in the backtest below.
        "itm_points": 200 if index == "NIFTY" else 200,
        "allow_long": True,
        "allow_short": True,
        "entry_score_long": entry_long,
        "entry_score_short": entry_short,
        "exit_score_long": exit_long,
        "exit_score_short": exit_short,
        "confirm_candles": 2,                     # two consecutive completed candles
        "stop_loss": stop,
        "target": target,
        "max_hold": {"unit": "minutes", "value": hold_val},
        "max_trades_per_day": 2,                  # the prompt asks for 2
        "max_open_positions": 1,
        "cost_points": 0.0,                       # brokerage + fees expressed in index points
        "slippage_points": 0.5,
        "entry_from": 10 * 60,                    # 10:00 — skip opening noise
        "entry_cutoff": 15 * 60 + 15,             # 15:15 — no fresh entries
        "squareoff": 15 * 60 + 25,                # 15:25 — mandatory square-off
        "reversal_mode": "exit_only",
    }


DEFAULTS: dict = {
    "running": True,                              # paper always safe; live is not implemented
    "indices": {k: _index_defaults(k) for k in INDICES},
    # shared stale-score guard: do not evaluate a tape row older than this many minutes
    "score_max_age_min": 3,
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
    n = int(_num(v, what))
    return max(lo, min(hi, n))


RISK_UNITS = ("premium_pct", "premium_pts", "index_pts")


def _clean_sl_tgt(v: dict, key: str, kind: str) -> dict:
    """SL / TGT block: {enabled, unit, value}.

    ``unit`` is ``premium_pct`` (% of entry premium), ``premium_pts``
    (rupees per unit on the option leg), or ``index_pts`` (legacy — index
    spot movement from entry_spot; retained so historical saved configs
    don't silently change behaviour on load).

    Backward compat: a config saved before this change only carries
    ``points``. We migrate it on load — unit defaults to ``index_pts``
    (preserving the old live behaviour) and ``value`` is copied from
    ``points``. The engine honours whichever unit is set.
    """
    v = dict(v or {})
    # Migrate legacy {points: N} shape.
    if "value" not in v and "points" in v:
        v["value"] = v["points"]
        v.setdefault("unit", "index_pts")
    val = _num(v.get("value", 0), f"{key} {kind} value")
    if val < 0 or val > 10000:
        raise ValueError(f"{key} {kind} value must be between 0 and 10000")
    unit = str(v.get("unit", "premium_pct")).lower()
    if unit not in RISK_UNITS:
        unit = "premium_pct"
    return {
        "enabled": bool(v.get("enabled", False)),
        "unit": unit,
        "value": round(val, 2),
        # Keep ``points`` mirrored for backward compat — some older code
        # paths (and the summary chip in the UI) read this field. It is
        # authoritative only when unit == "index_pts".
        "points": round(val, 2),
    }


def _clean_hold(v: dict, key: str) -> dict:
    v = dict(v or {})
    unit = str(v.get("unit", "minutes")).lower()
    if unit not in HOLD_UNITS:
        raise ValueError(f"{key} hold unit must be one of {', '.join(HOLD_UNITS)}")
    if unit == "expiry":
        return {"unit": "expiry", "value": 0}
    val = int(_num(v.get("value", 0), f"{key} hold value"))
    limits = {"minutes": (1, 375), "hours": (1, 6), "days": (1, 7)}[unit]
    if not limits[0] <= val <= limits[1]:
        raise ValueError(f"{key} hold must be between {limits[0]} and {limits[1]} {unit}")
    return {"unit": unit, "value": val}


def _clean_index(key: str, v: dict, current: dict) -> dict:
    v = dict(v or {})
    entry = {}
    if "enabled" in v:
        entry["enabled"] = bool(v["enabled"])
    if "mode" in v:
        m = str(v["mode"]).lower()
        if m not in MODES:
            raise ValueError(f"{key} mode must be paper or live")
        entry["mode"] = m
    if "itm_points" in v:
        pts = int(_num(v["itm_points"], f"{key} ITM points"))
        if pts not in ITM_POINTS[key]:
            allowed = ", ".join("ATM" if x == 0 else f"ITM {x}" for x in ITM_POINTS[key])
            raise ValueError(f"{key} strike must be one of {allowed}")
        entry["itm_points"] = pts
    for b in ("allow_long", "allow_short"):
        if b in v:
            entry[b] = bool(v[b])
    for field, lo, hi in [
        ("entry_score_long", 1, 100),
        ("entry_score_short", -100, -1),
        ("exit_score_long", -100, 100),
        ("exit_score_short", -100, 100),
    ]:
        if field in v:
            n = _num(v[field], f"{key} {field.replace('_', ' ')}")
            if not lo <= n <= hi:
                raise ValueError(f"{key} {field} must be between {lo} and {hi}")
            entry[field] = round(n, 1)
    if "confirm_candles" in v:
        n = int(_num(v["confirm_candles"], f"{key} confirm candles"))
        if not 1 <= n <= 5:
            raise ValueError(f"{key} confirm candles must be between 1 and 5")
        entry["confirm_candles"] = n
    if "stop_loss" in v:
        entry["stop_loss"] = _clean_sl_tgt(v["stop_loss"], key, "stop")
    if "target" in v:
        entry["target"] = _clean_sl_tgt(v["target"], key, "target")
    if "max_hold" in v:
        entry["max_hold"] = _clean_hold(v["max_hold"], key)
    if "max_trades_per_day" in v:
        n = int(_num(v["max_trades_per_day"], f"{key} max trades/day"))
        if not 1 <= n <= 20:
            raise ValueError(f"{key} max trades/day must be between 1 and 20")
        entry["max_trades_per_day"] = n
    if "max_open_positions" in v:
        n = int(_num(v["max_open_positions"], f"{key} max open positions"))
        if not 1 <= n <= 5:
            raise ValueError(f"{key} max open positions must be between 1 and 5")
        entry["max_open_positions"] = n
    if "cost_points" in v:
        n = _num(v["cost_points"], f"{key} cost")
        if not 0 <= n <= 1000:
            raise ValueError(f"{key} cost points must be between 0 and 1000")
        entry["cost_points"] = round(n, 2)
    if "slippage_points" in v:
        n = _num(v["slippage_points"], f"{key} slippage")
        if not 0 <= n <= 1000:
            raise ValueError(f"{key} slippage must be between 0 and 1000")
        entry["slippage_points"] = round(n, 2)
    if "entry_from" in v:
        entry["entry_from"] = _minute(v["entry_from"], f"{key} entry from")
    if "entry_cutoff" in v:
        entry["entry_cutoff"] = _minute(v["entry_cutoff"], f"{key} entry cutoff")
    if "squareoff" in v:
        entry["squareoff"] = _minute(v["squareoff"], f"{key} squareoff", lo=10 * 60)
    if "reversal_mode" in v:
        r = str(v["reversal_mode"]).lower()
        if r not in REVERSAL_MODES:
            raise ValueError(f"{key} reversal mode must be exit_only or exit_and_reverse")
        entry["reversal_mode"] = r
    merged = {**current, **entry}
    if merged["entry_from"] >= merged["entry_cutoff"]:
        raise ValueError(f"{key} entry window must start before it ends")
    if merged["entry_cutoff"] >= merged["squareoff"]:
        raise ValueError(f"{key} entry cutoff must be before the square-off")
    return entry


def clean(updates: dict | None, current: dict | None = None) -> dict:
    u = dict(updates or {})
    current = current or DEFAULTS
    out: dict = {}
    if "running" in u:
        out["running"] = bool(u["running"])
    if "score_max_age_min" in u:
        n = int(_num(u["score_max_age_min"], "score max age"))
        out["score_max_age_min"] = max(1, min(n, 30))
    if "indices" in u:
        if not isinstance(u["indices"], dict):
            raise ValueError("indices must be an object")
        idx: dict = {}
        for k, v in u["indices"].items():
            key = str(k).upper()
            if key not in INDICES:
                raise ValueError(f"index must be one of {', '.join(INDICES)}")
            cur = (current.get("indices") or {}).get(key) or _index_defaults(key)
            idx[key] = _clean_index(key, v, cur)
        out["indices"] = idx
    return out


def _merge(base: dict, upd: dict) -> dict:
    out = deepcopy(base)
    for k, v in upd.items():
        if k == "indices" and isinstance(v, dict):
            for ik, iv in v.items():
                cur = out["indices"].setdefault(ik, _index_defaults(ik))
                for f, fv in (iv or {}).items():
                    if f in ("stop_loss", "target", "max_hold") and isinstance(fv, dict):
                        cur[f] = {**(cur.get(f) or {}), **fv}
                    else:
                        cur[f] = fv
        else:
            out[k] = v
    return out


def index_cfg(cfg: dict, index: str) -> dict:
    return {**_index_defaults(index), **((cfg.get("indices") or {}).get(index) or {})}


def modes(cfg: dict) -> dict:
    """Current mode (paper | live) of every index — the shape the UI expects."""
    return {k: (cfg.get("indices") or {}).get(k, {}).get("mode", "paper") for k in INDICES}


def load(db, user_id: int) -> dict:
    row = (db.query(StrategyConfig)
             .filter(StrategyConfig.user_id == user_id,
                     StrategyConfig.strategy_name == CONFIG_NAME).first())
    stored = (row.config or {}) if row else {}
    merged = _merge(DEFAULTS, stored)
    # ensure every index exists with defaults even for an older stored config
    for k in INDICES:
        merged["indices"].setdefault(k, _index_defaults(k))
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


def reset(db, user_id: int) -> dict:
    row = (db.query(StrategyConfig)
             .filter(StrategyConfig.user_id == user_id,
                     StrategyConfig.strategy_name == CONFIG_NAME).first())
    if row is not None:
        row.config = deepcopy(DEFAULTS)
    else:
        db.add(StrategyConfig(user_id=user_id, strategy_name=CONFIG_NAME,
                              config=deepcopy(DEFAULTS)))
    db.commit()
    return load(db, user_id)


def hhmm(m) -> str:
    try:
        n = int(m)
    except Exception:
        return "—"
    return f"{n // 60:02d}:{n % 60:02d}"


def parse_hhmm(s) -> int:
    try:
        h, mm = str(s or "").split(":")
        return int(h) * 60 + int(mm)
    except Exception:
        return 0
