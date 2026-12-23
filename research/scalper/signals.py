"""
Signal logic for the Scalper. Pure functions. No I/O, no mutation.

The caller passes a chronological list of one-minute score candles for a single trading
day; each candle is ``{minute, score_open, score_high, score_low, score_close, spot}``
as the OI Lab bias tape writes them. Only CLOSED candles may be evaluated — a candle at
the current minute is still forming and is skipped by the caller.

CONFIRMATION — ``confirm_candles`` consecutive candles must satisfy the directional
threshold. Default is 2, named ``confirm_candles`` so a user can tighten it.
    LONG:  every candle's score_close >= entry_score_long
    SHORT: every candle's score_close <= entry_score_short
The signal is generated AFTER the last confirmation candle closes. The entry is the OPEN
of the NEXT candle (minute + 1), so no future candle is read to decide the trade.

EXITS — evaluated against a completed one-minute candle AFTER entry:
    score reversal: LONG exit when score_close <= exit_score_long
                    SHORT exit when score_close >= exit_score_short
    max hold:       minutes / hours → in-session; days / expiry → carries BTST
    SL:             index moved against entry by stop points (low for LONG, high for SHORT)
    TGT:            index moved in favour by target points
    EOD squareoff:  minute reaches cfg.squareoff

When a candle touches BOTH the stop AND the target, the engine takes the conservative
stop-first assumption and flags the trade as ambiguous — the user asked for exactly
this handling.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable, Optional


@dataclass
class EntrySignal:
    direction: str          # CE (long) | PE (short)
    signal_minute: int      # the LAST confirmation candle's minute
    signal_score: float     # score_close at that minute
    signal_spot: float      # index close at that minute
    confirm_from: int       # first confirmation candle's minute


def _is_bullish(score: float, threshold: float) -> bool:
    return score >= threshold


def _is_bearish(score: float, threshold: float) -> bool:
    return score <= threshold


def detect_entry(bars: list[dict], up_to_idx: int, icfg: dict) -> Optional[EntrySignal]:
    """Return a signal if the last ``confirm_candles`` closed bars confirm one direction.

    ``up_to_idx`` is the index of the most recent CLOSED candle to consider. The caller
    sets it so we never read a candle that is still forming.
    """
    n = int(icfg.get("confirm_candles") or 2)
    if up_to_idx + 1 < n:
        return None
    window = bars[up_to_idx - n + 1: up_to_idx + 1]
    if len(window) != n:
        return None
    long_th = float(icfg.get("entry_score_long"))
    short_th = float(icfg.get("entry_score_short"))
    bull = all(_is_bullish(float(b.get("score_close")), long_th) for b in window
               if b.get("score_close") is not None)
    bear = all(_is_bearish(float(b.get("score_close")), short_th) for b in window
               if b.get("score_close") is not None)
    # a candle with no score_close invalidates both
    has_scores = all(b.get("score_close") is not None for b in window)
    if not has_scores:
        return None
    last = window[-1]
    first = window[0]
    if bull and icfg.get("allow_long") and not bear:
        return EntrySignal("CE", int(last["minute"]), float(last["score_close"]),
                           float(last.get("spot") or 0.0), int(first["minute"]))
    if bear and icfg.get("allow_short") and not bull:
        return EntrySignal("PE", int(last["minute"]), float(last["score_close"]),
                           float(last.get("spot") or 0.0), int(first["minute"]))
    return None


# 2nd-entry pullback thresholds (per master prompt):
#   CE: day's max score_close must already be > SECOND_ENTRY_PRIOR_LONG (25),
#       then fire when a closed candle's score_close pulls back to <= SECOND_ENTRY_TRIGGER_LONG (5).
#   PE: day's min score_close must already be < SECOND_ENTRY_PRIOR_SHORT (-25),
#       then fire when a closed candle's score_close bounces to >= SECOND_ENTRY_TRIGGER_SHORT (-5).
# Direction follows the side that reached the prior extreme — "same direction".
SECOND_ENTRY_PRIOR_LONG = 25.0
SECOND_ENTRY_PRIOR_SHORT = -25.0
SECOND_ENTRY_TRIGGER_LONG = 5.0
SECOND_ENTRY_TRIGGER_SHORT = -5.0


def detect_second_entry(bars: list[dict], up_to_idx: int,
                        icfg: dict) -> Optional[EntrySignal]:
    """Second-entry pullback rule — used instead of :func:`detect_entry` when the
    engine is about to open the 2nd trade of the day for this index.

    CE fires when the day has already printed a score_close > 25 at any earlier
    closed candle and the current closed candle has pulled back to 5 or below.
    PE fires symmetrically on the short side. No ``confirm_candles`` gate here —
    this is a one-shot pullback trigger. The entry fills at the OPEN of minute+1
    exactly like a first entry, which the engine arranges via ``entry_bar``.
    """
    if up_to_idx < 0 or up_to_idx >= len(bars):
        return None
    cur = bars[up_to_idx]
    sc = cur.get("score_close")
    if sc is None:
        return None
    sc = float(sc)
    scores = [float(b["score_close"]) for b in bars[: up_to_idx + 1]
              if b.get("score_close") is not None]
    if not scores:
        return None
    day_max = max(scores)
    day_min = min(scores)
    sp = float(cur.get("spot") or 0.0)
    if (icfg.get("allow_long")
            and day_max > SECOND_ENTRY_PRIOR_LONG
            and sc <= SECOND_ENTRY_TRIGGER_LONG):
        return EntrySignal("CE", int(cur["minute"]), sc, sp, int(cur["minute"]))
    if (icfg.get("allow_short")
            and day_min < SECOND_ENTRY_PRIOR_SHORT
            and sc >= SECOND_ENTRY_TRIGGER_SHORT):
        return EntrySignal("PE", int(cur["minute"]), sc, sp, int(cur["minute"]))
    return None


def should_exit_on_score(direction: str, score_close: float, icfg: dict) -> bool:
    """Score-based exit test on a completed one-minute candle after entry."""
    if direction == "CE":
        return score_close <= float(icfg.get("exit_score_long"))
    return score_close >= float(icfg.get("exit_score_short"))


def hold_expired(entry_minute: int, entry_date, now_minute: int, now_date,
                 hold: dict) -> bool:
    """Has the max holding time elapsed? Minutes & hours live inside one session; days
    and expiry are handled at the engine level (BTST / expiry day square-off)."""
    unit = str(hold.get("unit") or "minutes").lower()
    val = int(hold.get("value") or 0)
    if unit == "expiry":
        return False                                  # engine squares off on expiry day
    if unit == "days":
        try:
            return (now_date - entry_date).days >= val
        except Exception:
            return False
    mins = val if unit == "minutes" else val * 60
    if now_date != entry_date:
        return True                                   # new day: minute-hold is done
    return now_minute - entry_minute >= mins


def check_sl_tgt(direction: str, entry_spot: float, bar: dict, icfg: dict,
                 entry_premium: Optional[float] = None,
                 current_premium: Optional[float] = None) -> dict:
    """Return the exit (if any) triggered by SL or TGT.

    Unit selection per config:
      * ``premium_pct`` — level is ``entry_premium × (1 ± value%)``.
        Needs current_premium (we compare the mark against the level).
      * ``premium_pts`` — level is ``entry_premium ± value``. Same input.
      * ``index_pts``  — legacy: compared against bar['spot_high/low/close']
        the same way this function worked before this change.

    For premium modes, a BOUGHT option (CE or PE) loses when premium falls
    and wins when premium rises. Direction doesn't flip the comparison —
    the direction is already baked into the leg we bought.

    For index_pts mode, the old sign convention is kept exactly:
      CE: SL when spot falls, TGT when spot rises
      PE: SL when spot rises, TGT when spot falls

    bar['spot_high'] / bar['spot_low'] are optional. When only `spot`
    (close) is given we check against the close.
    When both SL and TGT would fire inside the same candle, SL is taken.
    """
    sl = icfg.get("stop_loss") or {}
    tgt = icfg.get("target") or {}
    sl_on = bool(sl.get("enabled"))
    tgt_on = bool(tgt.get("enabled"))
    if not (sl_on or tgt_on):
        return {"hit": False}

    def _unit_of(r):
        u = str(r.get("unit", "")).lower()
        # legacy configs saved with only {enabled, points} — treat as index_pts
        if u not in ("premium_pct", "premium_pts", "index_pts"):
            return "index_pts"
        return u

    sl_unit = _unit_of(sl)
    tgt_unit = _unit_of(tgt)
    sl_val = float(sl.get("value") if sl.get("value") is not None else sl.get("points") or 0)
    tgt_val = float(tgt.get("value") if tgt.get("value") is not None else tgt.get("points") or 0)

    # ── Premium-based SL / TGT (preferred) ────────────────────────────
    # Any premium unit requires entry_premium + current_premium. If either
    # is missing we skip that leg of the check and leave only the legacy
    # index check active, so a tick with no quote never fires a bogus SL.
    def _premium_level(unit: str, val: float, is_stop: bool) -> Optional[float]:
        if entry_premium is None or entry_premium <= 0:
            return None
        delta = entry_premium * (val / 100.0) if unit == "premium_pct" else val
        return round(entry_premium - delta if is_stop else entry_premium + delta, 2)

    sl_hit = False; tgt_hit = False
    sl_level = tgt_level = None

    if sl_on and sl_unit in ("premium_pct", "premium_pts"):
        lvl = _premium_level(sl_unit, sl_val, is_stop=True)
        if lvl is not None and current_premium is not None and current_premium <= lvl:
            sl_hit = True; sl_level = lvl
    if tgt_on and tgt_unit in ("premium_pct", "premium_pts"):
        lvl = _premium_level(tgt_unit, tgt_val, is_stop=False)
        if lvl is not None and current_premium is not None and current_premium >= lvl:
            tgt_hit = True; tgt_level = lvl

    # ── Legacy INDEX-pts path (only for legs still on that unit) ─────
    hi = bar.get("spot_high")
    lo = bar.get("spot_low")
    close = bar.get("spot")
    if hi is None:
        hi = close
    if lo is None:
        lo = close
    if sl_on and sl_unit == "index_pts" and not sl_hit:
        if direction == "CE":
            lvl = entry_spot - sl_val
            if lo is not None and lo <= lvl: sl_hit = True; sl_level = lvl
        else:
            lvl = entry_spot + sl_val
            if hi is not None and hi >= lvl: sl_hit = True; sl_level = lvl
    if tgt_on and tgt_unit == "index_pts" and not tgt_hit:
        if direction == "CE":
            lvl = entry_spot + tgt_val
            if hi is not None and hi >= lvl: tgt_hit = True; tgt_level = lvl
        else:
            lvl = entry_spot - tgt_val
            if lo is not None and lo <= lvl: tgt_hit = True; tgt_level = lvl

    if sl_hit and tgt_hit:
        return {"hit": True, "reason": "STOP", "level": sl_level, "ambiguous": True}
    if sl_hit:
        return {"hit": True, "reason": "STOP", "level": sl_level}
    if tgt_hit:
        return {"hit": True, "reason": "TARGET", "level": tgt_level}
    return {"hit": False}


def pnl_points(direction: str, entry_spot: float, exit_spot: float,
               cost_points: float, slippage_points: float) -> dict:
    """Points earned on the INDEX price. Costs are expressed in index points so they fit
    both the bought-option assumption (where index points proxy the underlying move) and
    pure futures/index-point backtests. Caller supplies sensible costs.
    """
    raw = (exit_spot - entry_spot) if direction == "CE" else (entry_spot - exit_spot)
    costs = float(cost_points) + float(slippage_points)
    net = raw - costs
    return {"gross": round(raw, 2), "costs": round(costs, 2), "net": round(net, 2)}


def excursions(direction: str, entry_spot: float, bars_after: Iterable[dict]) -> dict:
    """Max favourable / adverse excursion in points over the bars traversed while open."""
    best = 0.0
    worst = 0.0
    for b in bars_after:
        hi = b.get("spot_high") if b.get("spot_high") is not None else b.get("spot")
        lo = b.get("spot_low") if b.get("spot_low") is not None else b.get("spot")
        if hi is None or lo is None:
            continue
        up = hi - entry_spot
        dn = entry_spot - lo
        if direction == "CE":
            best = max(best, up)
            worst = max(worst, dn)
        else:
            best = max(best, dn)
            worst = max(worst, up)
    return {"max_fav": round(best, 2), "max_adv": round(worst, 2)}


def classify(net_points: float) -> str:
    if abs(net_points) < 1e-6:
        return "BREAKEVEN"
    return "WIN" if net_points > 0 else "LOSS"
