"""
OI 4-quadrant interpretation.

Same OI-change number means opposite things depending on which way price moved:

    CE OI ↑  +  price ↑  →  SHORT_COVER     (writers buying back; bullish)
    CE OI ↑  +  price ↓  →  FRESH_SHORT     (new call writers; bearish for buyers)
    CE OI ↓  +  price ↑  →  LONG_BUILDUP    (OTM holders closing, some new longs; mild bullish)
    CE OI ↓  +  price ↓  →  LONG_UNWIND     (holders exiting losers; mild bearish)

    PE OI ↑  +  price ↓  →  FRESH_SHORT     (new put writers confident spot holds; bearish)
    PE OI ↑  +  price ↑  →  SHORT_COVER     (put writers covering; bullish for buyers of CE)
    PE OI ↓  +  price ↑  →  LONG_UNWIND     (put holders exiting; bullish)
    PE OI ↓  +  price ↓  →  LONG_BUILDUP    (new put longs; bearish)

This is read by every options desk. Giving the user the label (not the raw
number) is what turns "25,800 CE has heavy OI" into "writers added 1.2M at
25,800 while spot fell — they're defending that level, don't buy CE near it".
"""
from __future__ import annotations

from typing import Optional

ACTIONS = {
    "SHORT_COVER":  "Writers covering — bullish lean",
    "FRESH_SHORT":  "New writers — bearish lean for this side",
    "LONG_BUILDUP": "New option buyers — mild bullish",
    "LONG_UNWIND":  "Option holders exiting — mild bearish",
}


def _classify(side: str, oi_up: bool, price_up: bool) -> str:
    """Return one of SHORT_COVER / FRESH_SHORT / LONG_BUILDUP / LONG_UNWIND."""
    if side == "CE":
        if oi_up and price_up:   return "SHORT_COVER"
        if oi_up and not price_up: return "FRESH_SHORT"
        if (not oi_up) and price_up: return "LONG_BUILDUP"
        return "LONG_UNWIND"
    # PE
    if oi_up and not price_up: return "FRESH_SHORT"
    if oi_up and price_up:     return "SHORT_COVER"
    if (not oi_up) and price_up: return "LONG_UNWIND"
    return "LONG_BUILDUP"


def _meaning(side: str, action: str, strike: int, spot: Optional[float]) -> str:
    base = ACTIONS.get(action, action)
    if spot is None:
        return base
    if side == "CE" and action == "FRESH_SHORT":
        return f"Fresh CE writers at {strike} with spot falling — writers defending {strike} resistance"
    if side == "CE" and action == "SHORT_COVER":
        return f"CE writers covering at {strike} with spot rising — resistance giving way"
    if side == "PE" and action == "FRESH_SHORT":
        return f"Fresh PE writers at {strike} with spot rising — writers defending {strike} support"
    if side == "PE" and action == "SHORT_COVER":
        return f"PE writers covering at {strike} with spot falling — support giving way"
    return base


def build(chain: dict, spot_change: Optional[float], top_n: int = 6) -> dict:
    """Walk the chain rows, take the top N strikes by |oi_chg| on each side,
    and label each with a quadrant action."""
    if not chain or not chain.get("ok"):
        return {"ok": False, "why": (chain or {}).get("why") or "chain unavailable"}
    rows = chain.get("rows") or []
    if not rows:
        return {"ok": False, "why": "no chain rows"}
    spot = chain.get("spot")
    price_up = (spot_change is not None and spot_change > 0)
    # Even when spot is essentially flat (within 0.05%), we still label — users
    # want to know the WRITER posture even on a quiet day.
    ce = [r for r in rows if r.get("ce_chg") is not None]
    pe = [r for r in rows if r.get("pe_chg") is not None]
    ce.sort(key=lambda r: abs(float(r.get("ce_chg") or 0)), reverse=True)
    pe.sort(key=lambda r: abs(float(r.get("pe_chg") or 0)), reverse=True)

    def _emit(side: str, src: list) -> list:
        out = []
        for r in src[:top_n]:
            key = "ce_chg" if side == "CE" else "pe_chg"
            chg = float(r.get(key) or 0)
            if chg == 0:
                continue
            action = _classify(side, chg > 0, price_up)
            strike = int(r.get("strike") or 0)
            out.append({
                "strike": strike,
                "oi_chg": chg,
                "oi_now": r.get("ce_oi" if side == "CE" else "pe_oi"),
                "action": action,
                "meaning": _meaning(side, action, strike, spot),
                "last": r.get("ce_last" if side == "CE" else "pe_last"),
            })
        return out

    ce_actions = _emit("CE", ce)
    pe_actions = _emit("PE", pe)

    # Aggregate posture: are writers net-defending UP or DOWN?
    posture = _posture(ce_actions, pe_actions)

    return {"ok": True, "spot": spot, "price_up": bool(price_up),
            "spot_change": spot_change,
            "ce_actions": ce_actions, "pe_actions": pe_actions,
            "posture": posture}


def _posture(ce: list, pe: list) -> dict:
    """One-line summary across all the top strikes.

    Heuristic:
      - heavy FRESH_SHORT on CE → writers call-side dominant → cap on upside
      - heavy FRESH_SHORT on PE → writers put-side dominant → floor under
      - SHORT_COVER on one side while the other has FRESH_SHORT → trending that way
    """
    ce_fresh = sum(abs(a["oi_chg"]) for a in ce if a["action"] == "FRESH_SHORT")
    ce_cover = sum(abs(a["oi_chg"]) for a in ce if a["action"] == "SHORT_COVER")
    pe_fresh = sum(abs(a["oi_chg"]) for a in pe if a["action"] == "FRESH_SHORT")
    pe_cover = sum(abs(a["oi_chg"]) for a in pe if a["action"] == "SHORT_COVER")
    net_ce = ce_fresh - ce_cover
    net_pe = pe_fresh - pe_cover
    if net_pe > 0 and net_ce <= 0:
        verdict = "BULLISH — PE writers dominant, CE writers covering"
    elif net_ce > 0 and net_pe <= 0:
        verdict = "BEARISH — CE writers dominant, PE writers covering"
    elif net_ce > 0 and net_pe > 0:
        verdict = "RANGE — both-side writers (expiry squeeze)"
    elif net_ce < 0 and net_pe < 0:
        verdict = "VOLATILE — both-side writers covering"
    else:
        verdict = "NEUTRAL — no clear writer posture"
    return {"verdict": verdict,
            "ce_fresh": ce_fresh, "ce_cover": ce_cover,
            "pe_fresh": pe_fresh, "pe_cover": pe_cover,
            "net_ce": net_ce, "net_pe": net_pe}
