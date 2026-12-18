"""
Aaj Ka Setup — the live, intraday sibling of Kal Ka Setup.

Composes the same per-section computers in ``report.py`` against TODAY, adds a
rule-based **recommender** that reads bias + chain + levels + IV regime and
prints one concrete trade call:

    BUY NIFTY 25800 CE @ ₹142  ·  SL ₹110  ·  TGT ₹195  ·  R:R 1.7

The recommender is intentionally conservative: when the edge is weak it says
``WAIT`` with the reason, so a user watching the card isn't nudged into a
forced entry. Nothing in this module places orders. Nothing in oi_lab,
oi_xray2, scalper, auto trade or any other package is touched.

Cheap to call every 20–30s: one broker chain fetch (chain is cached by
``oi_autotrade.contracts``), one quote for the recommended contract, the rest
is market_store reads + pure math on existing data frames.
"""
from __future__ import annotations

import math
from datetime import date, datetime
from typing import Optional

from core.logger import get_logger
from research.kal_ka_setup import report as RP

logger = get_logger("research.kal_ka_setup.live")


# ── helpers ────────────────────────────────────────────────────────────

def _round(v, nd: int = 2) -> Optional[float]:
    try:
        f = float(v)
        return round(f, nd) if math.isfinite(f) else None
    except Exception:
        return None


def _hhmm(m) -> str:
    try:
        n = int(m)
        return f"{n // 60:02d}:{n % 60:02d}"
    except Exception:
        return "—"


def _ist_now() -> datetime:
    try:
        from research.oi_lab import indices as IX
        return IX.now_ist()
    except Exception:
        return datetime.now()


def _dte_days(expiry_s: Optional[str], today: date) -> Optional[int]:
    if not expiry_s:
        return None
    try:
        exp = date.fromisoformat(expiry_s[:10])
        return max(0, (exp - today).days)
    except Exception:
        return None


# ── live sections ──────────────────────────────────────────────────────

def _live_sections(db, broker, user_id: int, index: str, today: date) -> dict:
    """Run only the sections that are useful intraday. Each is wrapped so a
    missing data source becomes {"ok": False, "why": ...} rather than a crash.
    """
    sections = {}

    def _safe(key, fn, *a, **kw):
        try:
            sections[key] = fn(*a, **kw)
        except Exception as exc:
            logger.warning("aaj section %s failed: %s", key, exc)
            sections[key] = {"ok": False, "why": f"{type(exc).__name__}: {exc}"[:200]}

    # Chain first — it carries spot + expiry which the recommender needs.
    _safe("chain",       RP.section_option_chain, broker, index)
    _safe("levels",      RP.section_levels,       index, today, sections.get("chain"))
    _safe("technicals",  RP.section_technicals,   index, today)
    _safe("smart_money", RP.section_smart_money,  index, today)
    _safe("day_story",   RP.section_day_story,    index, today)
    _safe("risk_radar",  RP.section_risk_radar)
    return sections


# ── IV percentile from the existing xray2 route's data (non-mutating) ──

def _iv_percentile(index: str) -> Optional[float]:
    """Try to reuse whatever iv-percentile logic is exposed; else None.
    We do NOT import a route — we re-run its pure computation when possible."""
    try:
        from research.oi_xray2 import footprint as FP      # noqa: F401
        # oi_xray2 doesn't expose iv-percentile as a pure function in this
        # repo yet; the UI calls the route. Returning None here just means the
        # recommender won't add an "IV filter" chip — not a bug, just no data.
    except Exception:
        pass
    return None


# ── event blackout ─────────────────────────────────────────────────────

def _event_blackout(sections: dict, minutes_ahead: int = 120) -> Optional[dict]:
    rr = sections.get("risk_radar") or {}
    items = rr.get("items") or []
    now = _ist_now()
    for e in items:
        try:
            when = datetime.fromisoformat(e["when"].replace("Z", "+00:00"))
            if when.tzinfo is not None:
                when = when.replace(tzinfo=None)
            delta_min = (when - now).total_seconds() / 60.0
            if 0 <= delta_min <= minutes_ahead and (e.get("impact") == "high"):
                return {"label": e.get("label"), "in_minutes": int(delta_min),
                        "region": e.get("region"), "impact": e.get("impact")}
        except Exception:
            continue
    return None


# ── session window ─────────────────────────────────────────────────────

def _session_state(now: datetime) -> dict:
    m = now.hour * 60 + now.minute
    open_m = 9 * 60 + 15
    close_m = 15 * 60 + 30
    if m < open_m:
        return {"state": "pre_open", "minutes_to_open": open_m - m}
    if m > close_m:
        return {"state": "closed", "minutes_past_close": m - close_m}
    return {"state": "live", "minutes_from_open": m - open_m,
            "minutes_to_close": close_m - m}


# ── per-side evaluator ─────────────────────────────────────────────────

def _greeks_for(direction: str, chain: dict, strike: int, premium, dte, broker=None) -> dict:
    """Thin wrapper: pull IV from broker quote if present, else let greeks.compute
    back it out from the premium or fall back to the ATM straddle estimate."""
    try:
        from research.kal_ka_setup import greeks as GR
    except Exception:
        return {"ok": False, "why": "greeks module unavailable"}
    spot = float(chain.get("spot") or 0.0)
    straddle = chain.get("straddle")
    # Try to read lot size from the chain's option_leg path via contracts (best effort)
    lot_size = None
    try:
        from research.oi_autotrade import contracts as CT
        if broker is not None:
            r = CT.resolve(broker, chain.get("index") or "NIFTY", direction, spot,
                           expiry_kind="weekly", itm_points=abs(int(strike) - int(chain.get("atm") or 0)),
                           today=None)
            if r.get("ok"):
                lot_size = int(r.get("lot_size") or 0) or None
    except Exception:
        pass
    return GR.compute(side=direction, spot=spot, strike=float(strike),
                      premium=(float(premium) if premium is not None else None),
                      dte_days=(int(dte) if dte is not None else 7),
                      straddle_price=(float(straddle) if straddle is not None else None),
                      lot_size=lot_size)


def _evaluate_side(direction: str, index: str, chain: dict, levels: dict,
                   bias: str, score: int, today: date) -> dict:
    """Evaluate ONE side (CE or PE) independently with its own status,
    confidence score, entry/SL/TGT and reasons/blockers.

    Status ladder (highest to lowest):
        ARMED   — bias agrees with this side AND trigger is close/broken
                  AND R:R > 1 AND structure confirms. Trade this if it fires.
        WATCH   — bias is neutral or lightly leaning; trigger is far; wait.
        WEAK    — bias actively opposes this side; chasing here is dangerous.
        INVALID — no premium / no trigger level / data missing.
    """
    spot = float(chain.get("spot") or 0.0)
    atm = int(chain.get("atm") or 0)
    dte = _dte_days(chain.get("expiry"), today)

    # strike choice: ATM on expiry day, ITM otherwise so delta > 0.5
    itm_pts = 0 if (dte is not None and dte <= 1) else (100 if index.upper() == "NIFTY" else 200)
    strike = atm - itm_pts if direction == "CE" else atm + itm_pts

    # premium lookup from the chain rows already carried
    premium = None
    for r in chain.get("rows") or []:
        if int(r.get("strike") or 0) == int(strike):
            premium = r.get("ce_last") if direction == "CE" else r.get("pe_last")
            break

    ladder = {x["label"]: float(x["level"]) for x in (levels.get("ladder") or [])
              if x.get("level") is not None}
    today_high = ladder.get("Today's High")
    today_low  = ladder.get("Today's Low")
    sma20      = ladder.get("20-DMA")
    swing_low  = ladder.get("Prev Swing Low")
    swing_high = ladder.get("Prev Swing High")

    if direction == "CE":
        trigger_level = today_high
        sl_candidates = [v for v in (sma20, swing_low) if v is not None]
        sl_level = max(sl_candidates) if sl_candidates else None
        tgt_level = swing_high if swing_high else (
            float(chain.get("expected_high")) if chain.get("expected_high") else None)
        entry_trigger = (f"Close above Today's High ({_round(today_high, 2)})"
                         if today_high else "Close above intraday resistance")
    else:
        trigger_level = today_low
        sl_candidates = [v for v in (sma20, swing_high) if v is not None]
        sl_level = min(sl_candidates) if sl_candidates else None
        tgt_level = swing_low if swing_low else (
            float(chain.get("expected_low")) if chain.get("expected_low") else None)
        entry_trigger = (f"Close below Today's Low ({_round(today_low, 2)})"
                         if today_low else "Close below intraday support")

    delta_est = 0.5 if itm_pts == 0 else 0.7
    sl_idx_pts = (abs(trigger_level - sl_level)
                  if (sl_level is not None and trigger_level is not None) else None)
    tgt_idx_pts = (abs(tgt_level - trigger_level)
                   if (tgt_level is not None and trigger_level is not None) else None)
    sl_opt_pts = round(sl_idx_pts * delta_est, 2) if sl_idx_pts is not None else None
    tgt_opt_pts = round(tgt_idx_pts * delta_est, 2) if tgt_idx_pts is not None else None
    sl_premium = round(premium - sl_opt_pts, 2) if (premium is not None and sl_opt_pts is not None) else None
    tgt_premium = round(premium + tgt_opt_pts, 2) if (premium is not None and tgt_opt_pts is not None) else None
    rr = round(tgt_opt_pts / sl_opt_pts, 2) if (sl_opt_pts and tgt_opt_pts and sl_opt_pts > 0) else None
    distance_pts = _round(abs(spot - trigger_level), 2) if trigger_level is not None else None
    broke = (trigger_level is not None and spot >= trigger_level) if direction == "CE" \
            else (trigger_level is not None and spot <= trigger_level)

    # ── confidence scoring (0-100) ────────────────────────────────
    conf = 50     # neutral baseline
    reasons: list[str] = []
    blockers: list[str] = []

    # bias alignment
    if (direction == "CE" and score >= 2) or (direction == "PE" and score <= -2):
        conf += 25
        reasons.append(f"bias {bias} (score {score:+d})")
    elif (direction == "CE" and score <= -2) or (direction == "PE" and score >= 2):
        conf -= 30
        blockers.append(f"bias {bias} opposes {direction}")
    else:
        reasons.append(f"bias neutral (score {score:+d})")

    # PCR support
    pcr = chain.get("pcr")
    if pcr is not None:
        if direction == "CE":
            if pcr < 0.7:   conf += 10; reasons.append(f"PCR {pcr} (support heavy)")
            elif pcr > 1.3: conf -= 10; blockers.append(f"PCR {pcr} (writers on calls)")
        else:
            if pcr > 1.3:   conf += 10; reasons.append(f"PCR {pcr} (resistance heavy)")
            elif pcr < 0.7: conf -= 10; blockers.append(f"PCR {pcr} (writers on puts)")

    # distance to trigger
    if broke:
        conf += 8; reasons.append("trigger already broken")
    elif distance_pts is not None:
        ref_pts = 50 if index.upper() == "NIFTY" else 150
        if distance_pts <= ref_pts * 0.4:
            conf += 6; reasons.append(f"{distance_pts} pts to trigger")
        elif distance_pts > ref_pts * 2:
            conf -= 10; blockers.append(f"trigger {distance_pts} pts away")

    # R:R
    if rr is not None:
        if rr >= 1.5: conf += 8; reasons.append(f"R:R 1:{rr}")
        elif rr >= 1: reasons.append(f"R:R 1:{rr}")
        else:         conf -= 12; blockers.append(f"thin R:R 1:{rr}")

    # biggest OI add position
    bca = chain.get("biggest_ce_add") or {}
    bpo = chain.get("biggest_pe_oi") or {}
    if direction == "CE" and bca.get("strike") is not None and bca["strike"] <= strike:
        conf -= 6; blockers.append(f"heavy call writer at {bca['strike']}")
    if direction == "PE" and bpo.get("strike") is not None and bpo["strike"] >= strike:
        conf -= 6; blockers.append(f"heavy put wall at {bpo['strike']}")

    # clamp
    conf = max(0, min(100, int(round(conf))))

    # status derivation
    if premium is None or trigger_level is None or sl_level is None or tgt_level is None:
        status = "INVALID"
    elif conf >= 70 and rr and rr >= 1.0 and not any("opposes" in b for b in blockers):
        status = "ARMED"
    elif conf >= 50:
        status = "WATCH"
    else:
        status = "WEAK"

    # Greeks (Black-Scholes) — delta/gamma/theta/vega for this strike.
    greeks = _greeks_for(direction, chain, int(strike), premium, dte)
    # Flag theta risk — > ₹200/hr burn at 1 lot is enough to warn on
    if greeks.get("ok") and greeks.get("theta_burn_inr_per_hour"):
        if greeks["theta_burn_inr_per_hour"] >= 200:
            blockers.append(f"theta burn ~₹{int(greeks['theta_burn_inr_per_hour'])}/hr")

    return {
        "direction": direction,
        "status": status,
        "confidence": conf,
        "strike": int(strike), "moneyness": "ATM" if itm_pts == 0 else f"ITM {itm_pts}",
        "dte": dte,
        "premium": _round(premium, 2),
        "entry_trigger": entry_trigger,
        "trigger_level": _round(trigger_level, 2),
        "trigger_broken": bool(broke),
        "distance_pts": distance_pts,
        "sl_index": _round(sl_level, 2), "sl_index_pts": _round(sl_idx_pts, 2),
        "sl_opt_pts": sl_opt_pts, "sl_premium": sl_premium,
        "tgt_index": _round(tgt_level, 2), "tgt_index_pts": _round(tgt_idx_pts, 2),
        "tgt_opt_pts": tgt_opt_pts, "tgt_premium": tgt_premium,
        "rr": rr, "delta_est": delta_est,
        "greeks": greeks,
        "reasons": reasons, "blockers": blockers,
    }


# ── the recommender (dual-side) ────────────────────────────────────────

def _recommend(broker, index: str, sections: dict, today: date) -> dict:
    """Evaluate BOTH CE and PE independently. A single trade recommendation is
    picked as the side with the higher confidence IF it's ARMED; otherwise we
    say WAIT but still show both sides so the user can act on whichever
    confirms during the session.

    This is what makes the view feel like a true X-ray — both sides visible
    at all times, each with its own entry / SL / TGT / status, so when
    sentiment flips mid-session (say, after 1 PM) the user already has the
    other side mapped out with a ready entry.

    Hard guard rails (still return WAIT with no sides):
      - session is pre-open or closed
      - HIGH-impact event in the next 120 minutes
      - chain unavailable
      - levels unavailable
    """
    now = _ist_now()
    session = _session_state(now)
    if session["state"] != "live":
        return {"verdict": "WAIT",
                "reason": f"Session is {session['state']}",
                "session": session}

    blackout = _event_blackout(sections, minutes_ahead=120)
    if blackout:
        return {"verdict": "WAIT",
                "reason": f"HIGH-impact event in {blackout['in_minutes']}m: {blackout['label']}",
                "session": session, "blackout": blackout}

    chain = sections.get("chain") or {}
    levels = sections.get("levels") or {}
    if not chain.get("ok"):
        return {"verdict": "WAIT",
                "reason": chain.get("why") or "chain unavailable",
                "session": session}
    if not levels.get("ok"):
        return {"verdict": "WAIT",
                "reason": levels.get("why") or "levels unavailable",
                "session": session}

    score = int(levels.get("score") or 0)
    bias = levels.get("bias") or "neutral"
    spot = float(chain.get("spot") or 0.0)
    atm = int(chain.get("atm") or 0)
    step = int(chain.get("step") or 50)

    # Enrich levels with VWAP / ORB / PDH-PDL-PDC from intraday for triggers.
    enriched_levels = dict(levels)
    try:
        from research.kal_ka_setup import intraday as IN
        intraday = IN.build(index, today)
        if intraday.get("ok"):
            vwap = (intraday.get("vwap") or {}).get("vwap")
            orb = intraday.get("orb") or {}
            prev = intraday.get("prev_day") or {}
            extra = []
            if vwap is not None:
                extra.append({"label": "VWAP", "level": vwap, "kind": "mean"})
            if orb.get("ok"):
                extra.append({"label": "ORB High", "level": orb.get("high"), "kind": "resistance"})
                extra.append({"label": "ORB Low",  "level": orb.get("low"),  "kind": "support"})
            if prev.get("ok"):
                extra.append({"label": "PDH", "level": prev.get("pdh"), "kind": "resistance"})
                extra.append({"label": "PDL", "level": prev.get("pdl"), "kind": "support"})
                extra.append({"label": "PDC", "level": prev.get("pdc"), "kind": "mean"})
            # Append without disturbing the existing ladder that Levels Section 10 uses
            existing = list(enriched_levels.get("ladder") or [])
            enriched_levels["ladder"] = existing + extra
    except Exception as exc:
        logger.debug("intraday enrichment skipped: %s", exc)

    # Pull trend quality + divergence context for the recommender (soft-blocker).
    tq = {}
    dv = {}
    try:
        from research.kal_ka_setup import trend_quality as TQ
        tq = TQ.build(index, today) or {}
    except Exception:
        tq = {}
    try:
        from research.kal_ka_setup import divergence as DV
        dv = DV.build(today) or {}
    except Exception:
        dv = {}

    ce = _evaluate_side("CE", index, chain, enriched_levels, bias, score, today)
    pe = _evaluate_side("PE", index, chain, enriched_levels, bias, score, today)

    # Soft blockers added after side evaluation so they inform ARMED/WATCH.
    for side in (ce, pe):
        if tq.get("verdict") == "chop":
            side["blockers"].append(f"chop regime (TQ {tq.get('score')})")
            side["confidence"] = max(0, int(side["confidence"]) - 10)
        if dv.get("verdict") == "DIVERGING":
            side["blockers"].append(f"NIFTY-BN diverging")
            side["confidence"] = max(0, int(side["confidence"]) - 8)
        # Re-derive status if confidence dropped past the threshold
        if side["status"] == "ARMED" and side["confidence"] < 70:
            side["status"] = "WATCH"

    # Primary selection — the side we'd actually trade right now.
    primary_side = None
    cand = []
    if ce["status"] == "ARMED": cand.append(("CE", ce["confidence"]))
    if pe["status"] == "ARMED": cand.append(("PE", pe["confidence"]))
    if cand:
        cand.sort(key=lambda x: -x[1])
        primary_side = cand[0][0]

    verdict = "TRADE" if primary_side else "WAIT"

    out = {
        "verdict": verdict,
        "primary_side": primary_side,
        "bias": bias, "score": score,
        "factors": levels.get("factors") or [],
        "index": index.upper(),
        "spot": _round(spot, 2),
        "atm": atm, "step": step,
        "expected_low": chain.get("expected_low"),
        "expected_high": chain.get("expected_high"),
        "session": session,
        "sides": {"CE": ce, "PE": pe},
    }

    # When we have a primary, flatten its key fields at the top so the
    # existing paper tracker + change-detection in the UI keep working.
    if primary_side is not None:
        side = out["sides"][primary_side]
        out.update({
            "direction": primary_side,
            "strike": side["strike"],
            "moneyness": side["moneyness"],
            "dte": side["dte"],
            "premium": side["premium"],
            "entry_trigger": side["entry_trigger"],
            "trigger_level": side["trigger_level"],
            "distance_pts": side["distance_pts"],
            "sl_index": side["sl_index"], "sl_index_pts": side["sl_index_pts"],
            "sl_opt_pts": side["sl_opt_pts"], "sl_premium": side["sl_premium"],
            "tgt_index": side["tgt_index"], "tgt_index_pts": side["tgt_index_pts"],
            "tgt_opt_pts": side["tgt_opt_pts"], "tgt_premium": side["tgt_premium"],
            "rr": side["rr"], "delta_est": side["delta_est"],
        })
    else:
        # Give the user a reason the primary is unarmed.
        best = max(ce["confidence"], pe["confidence"])
        if best < 50:
            out["reason"] = f"Both sides WEAK — bias is {bias} (score {score:+d})"
        else:
            out["reason"] = f"Best side is WATCH ({best}% confidence) — waiting for trigger"

    return out


# ── public API ─────────────────────────────────────────────────────────

def build(db, broker, user_id: int, index: str,
          today: Optional[date] = None) -> dict:
    """One live snapshot for the UI. Safe to call every 20-30s.

    Also updates the paper-tracker row for today, so the UI's Today's Calls
    panel + totals stay fresh without a separate background loop.
    """
    today = today or _ist_now().date()
    index = (index or "NIFTY").upper()
    sections = _live_sections(db, broker, user_id, index, today)
    rec = _recommend(broker, index, sections, today)

    # Intraday levels (VWAP / ORB / PDH-PDL-PDC-PDV) — one computation per tick.
    # Broker passed so missing market_store bars for today fall back to a
    # direct Zerodha historical read rather than leaving the cards blank.
    intraday_levels: dict = {}
    try:
        from research.kal_ka_setup import intraday as IN
        intraday_levels = IN.build(index, today, broker=broker)
    except Exception as exc:
        logger.warning("intraday levels failed: %s", exc)
        intraday_levels = {"ok": False, "why": f"{type(exc).__name__}: {exc}"[:200]}

    # OI pulse (4-quadrant interpretation) — off the same chain the recommender used.
    oi_pulse: dict = {}
    try:
        from research.kal_ka_setup import oi_pulse as OP
        cover = sections.get("cover") or {}
        oi_pulse = OP.build(sections.get("chain") or {}, cover.get("change"))
    except Exception as exc:
        logger.warning("oi pulse failed: %s", exc)
        oi_pulse = {"ok": False, "why": f"{type(exc).__name__}: {exc}"[:200]}

    # Trend quality — trending vs chop (broker fallback matches intraday)
    trend_quality: dict = {}
    try:
        from research.kal_ka_setup import trend_quality as TQ
        trend_quality = TQ.build(index, today, broker=broker)
    except Exception as exc:
        trend_quality = {"ok": False, "why": f"{type(exc).__name__}: {exc}"[:200]}

    # NIFTY vs BANKNIFTY divergence — broker passed so today's live LTP
    # fills in when market_store hasn't closed the day yet.
    divergence: dict = {}
    try:
        from research.kal_ka_setup import divergence as DV
        divergence = DV.build(today, broker=broker)
    except Exception as exc:
        divergence = {"ok": False, "why": f"{type(exc).__name__}: {exc}"[:200]}

    # Session CVD sparkline — minute-by-minute cumulative delta
    cvd_series: list = []
    try:
        cvd_series = _cvd_series(index, today, broker=broker)
    except Exception as exc:
        logger.debug("cvd series failed: %s", exc)
        cvd_series = []

    # Session spot pulse — small snapshot of spot change for header freshness
    spot_pulse: dict = {}
    try:
        spot_pulse = _spot_pulse(broker, index)
    except Exception:
        spot_pulse = {}

    # Paper tracker — isolated, writes only to kal_aaj_call_log.
    tracker_out = {}
    try:
        from research.kal_ka_setup import paper_tracker as PT
        tracker_out = PT.tick(db, broker, user_id, index, today, rec)
    except Exception as exc:
        logger.warning("paper tracker tick failed: %s", exc)

    return {
        "version": 1,
        "index": index,
        "today": today.isoformat(),
        "built_at": datetime.utcnow().isoformat(),
        "built_at_ist": _ist_now().strftime("%H:%M:%S"),
        "recommendation": rec,
        "sections": sections,
        "intraday_levels": intraday_levels,
        "oi_pulse": oi_pulse,
        "trend_quality": trend_quality,
        "divergence": divergence,
        "cvd_series": cvd_series,
        "spot_pulse": spot_pulse,
        "tracker": tracker_out,
    }


# ── small helpers used by build() ─────────────────────────────────────

def _spot_pulse(broker, index: str) -> dict:
    """Live spot via broker.get_ltp — called more often by the small ticker
    route. Falls back to market_store last close when broker is absent."""
    try:
        from research.oi_lab import indices as IX
        key = IX.get(index)["spot"]
    except Exception:
        return {}
    if broker is not None:
        try:
            ltp = (broker.get_ltp([key]) or {}).get(key)
            if ltp:
                return {"spot": float(ltp), "source": "broker", "key": key}
        except Exception:
            pass
    # Fallback: last market_store close
    try:
        import pandas as pd
        from datetime import timedelta
        from research.market_store import store as MS
        today = _ist_now().date()
        d = MS.read("spot", index,
                    (today - timedelta(days=3)).isoformat(), today.isoformat(),
                    columns=["timestamp", "close"])
        if d is not None and not d.empty:
            d = d.sort_values("timestamp")
            return {"spot": float(d["close"].iloc[-1]), "source": "store", "key": key}
    except Exception:
        pass
    return {}


def spot_only(broker, index: str) -> dict:
    """Thin endpoint for the live-ticker route; just spot + prev close + change."""
    try:
        import pandas as pd
        from datetime import timedelta
        from research.market_store import store as MS
        today = _ist_now().date()
        d = MS.read("spot", index,
                    (today - timedelta(days=10)).isoformat(), today.isoformat(),
                    columns=["timestamp", "close"])
        prev_close = None
        if d is not None and not d.empty:
            d = d.copy()
            d["ts"] = pd.to_datetime(d["timestamp"])
            d["date"] = d["ts"].dt.date
            by_day = (d.groupby("date").agg(close=("close", "last"))
                        .reset_index().sort_values("date"))
            if len(by_day) >= 2:
                prev_close = float(by_day["close"].iloc[-2])
    except Exception:
        prev_close = None
    pulse = _spot_pulse(broker, index)
    spot = pulse.get("spot")
    chg = (spot - prev_close) if (spot is not None and prev_close is not None) else None
    pct = (chg / prev_close * 100.0) if (chg is not None and prev_close) else None
    return {"ok": spot is not None,
            "spot": spot, "prev_close": prev_close,
            "change": round(chg, 2) if chg is not None else None,
            "change_pct": round(pct, 2) if pct is not None else None,
            "source": pulse.get("source"),
            "at": _ist_now().strftime("%H:%M:%S")}


def _cvd_series(index: str, today, broker=None) -> list:
    """Minute-by-minute cumulative volume delta for today — used for a
    sparkline. Uses range-proxy if the index spot has no volume.

    Broker fallback mirrors intraday / trend_quality so the sparkline
    doesn't stay empty when market_store hasn't caught up today."""
    try:
        import pandas as pd
        from research.market_store import store as MS
    except Exception:
        return []
    d = MS.read("spot", index, today.isoformat(), today.isoformat(),
                columns=["timestamp", "open", "high", "low", "close", "volume"])
    if (d is None or d.empty) and broker is not None:
        from research.kal_ka_setup.intraday import _broker_minute_bars_today
        d = _broker_minute_bars_today(broker, index, today)
    if d is None or (hasattr(d, "empty") and d.empty) or len(d) == 0:
        return []
    d = d.copy()
    d["ts"] = pd.to_datetime(d["timestamp"])
    d = d.sort_values("ts").reset_index(drop=True)
    d["m"] = d["ts"].dt.hour * 60 + d["ts"].dt.minute
    bucket = (d["m"] // 5) * 5
    d["bucket"] = bucket
    bars = (d.groupby("bucket")
              .agg(open=("open", "first"), high=("high", "max"),
                   low=("low", "min"), close=("close", "last"),
                   volume=("volume", "sum"))
              .reset_index())
    bars["rng"] = (bars["high"] - bars["low"]).clip(lower=0.01)
    bars["frac_up"] = (bars["close"] - bars["low"]) / bars["rng"]
    v_total = bars["volume"].astype(float).sum()
    weight = bars["volume"].astype(float) if v_total > 0 else bars["rng"].astype(float)
    bars["delta"] = (2 * bars["frac_up"] - 1) * weight
    bars["cvd"] = bars["delta"].cumsum()
    out = []
    for _, r in bars.iterrows():
        out.append({"m": int(r["bucket"]), "cvd": round(float(r["cvd"]), 2)})
    return out
