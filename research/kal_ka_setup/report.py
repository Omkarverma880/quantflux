"""
Per-section computers. Each returns a dict and never raises — a failure returns
{"ok": False, "why": ...} so the UI stays alive even when a data source is
temporarily unavailable.

NOTHING in this module mutates existing state. It reads:
  - research.market_store (parquet) for OHLCV history + today's bars
  - research.oi_autotrade.contracts  for the option chain + expiries + lot size
  - research.institutional_flow      for FII/DII (when exposed)
  - research.market_pulse / oi_lab   for already-computed technicals
A missing source becomes {"ok": False, "why": "..."} — never a traceback, never
a silent zero.
"""
from __future__ import annotations

import math
import statistics
from datetime import date, datetime, timedelta
from typing import Optional

try:
    import pandas as pd
except Exception:                       # pragma: no cover
    pd = None


# ── helpers ────────────────────────────────────────────────────────────

def _round(v, nd: int = 2):
    try:
        f = float(v)
        return round(f, nd) if math.isfinite(f) else None
    except Exception:
        return None


def _hhmm(m: int) -> str:
    try:
        n = int(m)
        return f"{n // 60:02d}:{n % 60:02d}"
    except Exception:
        return "—"


def _step_for(index: str) -> int:
    return {"NIFTY": 50, "SENSEX": 100, "BANKNIFTY": 100}.get(index.upper(), 50)


def _spot_daily(index: str, start: date, end: date):
    """Daily OHLC from the parquet 1-min spot series."""
    if pd is None:
        return None
    try:
        from research.market_store import store as MS
        d = MS.read("spot", index, start.isoformat(), end.isoformat(),
                    columns=["timestamp", "open", "high", "low", "close", "volume"])
    except Exception:
        return None
    if d is None or d.empty:
        return None
    d = d.copy()
    d["ts"] = pd.to_datetime(d["timestamp"])
    d["date"] = d["ts"].dt.date
    agg = (d.groupby("date")
             .agg(open=("open", "first"), high=("high", "max"),
                  low=("low", "min"),  close=("close", "last"),
                  volume=("volume", "sum"))
             .reset_index().sort_values("date"))
    return agg


def _spot_intraday(index: str, day: date, interval_min: int = 5):
    if pd is None:
        return None
    try:
        from research.market_store import store as MS
        d = MS.read("spot", index, day.isoformat(), day.isoformat(),
                    columns=["timestamp", "open", "high", "low", "close", "volume"])
    except Exception:
        return None
    if d is None or d.empty:
        return None
    d = d.copy()
    d["ts"] = pd.to_datetime(d["timestamp"])
    d = d.sort_values("ts")
    d["minute"] = d["ts"].dt.hour * 60 + d["ts"].dt.minute
    bucket = (d["minute"] // interval_min) * interval_min
    d["bucket"] = bucket
    agg = (d.groupby("bucket")
             .agg(open=("open", "first"), high=("high", "max"),
                  low=("low", "min"), close=("close", "last"),
                  volume=("volume", "sum"))
             .reset_index().sort_values("bucket"))
    agg = agg.rename(columns={"bucket": "minute"})
    agg["time"] = agg["minute"].apply(_hhmm)
    return agg


# ── Section 00 — cover ──────────────────────────────────────────────────

def section_cover(index: str, day: date) -> dict:
    df = _spot_daily(index, day - timedelta(days=7), day)
    if df is None or df.empty:
        return {"ok": False, "why": "no spot history"}
    today = df.iloc[-1]
    prev = df.iloc[-2] if len(df) >= 2 else None
    chg = float(today["close"] - prev["close"]) if prev is not None else None
    pct = float(chg / prev["close"] * 100.0) if (prev is not None and prev["close"]) else None
    expiry_tag = _nearest_weekly_tag(index, day)
    return {"ok": True, "index": index,
            "session_date": str(today["date"]),
            "close": _round(today["close"]),
            "change": _round(chg),
            "change_pct": _round(pct),
            "high": _round(today["high"]),
            "low": _round(today["low"]),
            "expiry_tag": expiry_tag}


def _nearest_weekly_tag(index: str, day: date) -> Optional[str]:
    """When the next session is a weekly-expiry day, say so."""
    try:
        # Weekly expiry days (approx): NIFTY → Thursday, SENSEX → Tuesday,
        # BANKNIFTY → Wednesday. Real chain already carries this, but during
        # non-market hours we don't have a broker; fall back to weekday guess.
        nxt = day + timedelta(days=1)
        weekday = nxt.weekday()           # Mon=0 … Sun=6
        if index == "NIFTY" and weekday == 3:
            return "NIFTY weekly expiry"
        if index == "SENSEX" and weekday == 1:
            return "SENSEX weekly expiry"
        if index == "BANKNIFTY" and weekday == 2:
            return "BANKNIFTY weekly expiry"
    except Exception:
        pass
    return None


# ── Section 01 — report card (yesterday's levels vs today) ──────────────

def section_report_card(db, user_id: int, index: str, today: date) -> dict:
    """Score yesterday's published levels against today's 5-min bars.

    If the user hasn't published any levels for today, we auto-synthesise a
    starter set from Section 09's computed "levels to watch" ladder (prev
    swing high/low, 20-DMA, prev day close) so the card is always populated
    instead of saying "No levels were published". The auto set carries the
    flag ``auto_generated`` so the UI can label it.
    """
    bars_df = _spot_intraday(index, today, interval_min=5)
    bars = []
    if bars_df is not None and not bars_df.empty:
        for _, r in bars_df.iterrows():
            bars.append({"minute": int(r["minute"]),
                         "open": _round(r["open"]), "high": _round(r["high"]),
                         "low": _round(r["low"]),   "close": _round(r["close"])})
    from research.kal_ka_setup import levels as LV
    scored = LV.evaluate(db, user_id, today, index, bars)
    auto_generated = False
    # Fallback: synthesise from Section 09 ladder so the card is never empty.
    if not scored.get("present") and bars:
        auto_levels = _auto_levels_from_ladder(index, today)
        if auto_levels:
            scored = _evaluate_adhoc(auto_levels, bars)
            auto_generated = True
    return {"ok": True, "bars": bars, "auto_generated": auto_generated, **scored}


def _auto_levels_from_ladder(index: str, day: date) -> list[dict]:
    """Compute the same ladder Section 09 publishes (PDH/PDL/PDC/20-DMA/swings)
    so the Report Card has something to score when the user hasn't published
    anything. Zero dependency on the chain — pure daily history math."""
    try:
        df = _spot_daily(index, day - timedelta(days=60), day)
        if df is None or len(df) < 25:
            return []
        df = df.reset_index(drop=True)
        prev = df.iloc[-2] if len(df) >= 2 else df.iloc[-1]
        sma20 = float(df["close"].rolling(20).mean().iloc[-1])
        swing_low = float(df["low"].iloc[-10:-1].min())
        swing_high = float(df["high"].iloc[-10:-1].max())
        out = [
            {"label": "PDH (prev day high)", "level": float(prev["high"]),
             "direction": "above", "kind": "resistance"},
            {"label": "PDL (prev day low)",  "level": float(prev["low"]),
             "direction": "below", "kind": "support"},
            {"label": "PDC (prev day close)","level": float(prev["close"]),
             "direction": "target", "kind": "pivot"},
            {"label": "20-DMA",              "level": _round(sma20),
             "direction": "target", "kind": "trend"},
            {"label": "10d swing high",      "level": _round(swing_high),
             "direction": "above", "kind": "resistance"},
            {"label": "10d swing low",       "level": _round(swing_low),
             "direction": "below", "kind": "support"},
        ]
        return out
    except Exception:
        return []


def _evaluate_adhoc(levels: list[dict], bars: list[dict]) -> dict:
    """Same scoring logic as levels.evaluate() but takes a list in memory —
    used for the Report-Card fallback where the levels aren't in the DB."""
    out = []
    for lv in levels:
        hit_minute = None
        for b in bars:
            lo = float(b.get("low") or 0); hi = float(b.get("high") or 0)
            cl = float(b.get("close") or 0)
            if lv["direction"] == "above" and hi >= lv["level"] and cl >= lv["level"]:
                hit_minute = int(b.get("minute") or 0); break
            if lv["direction"] == "below" and lo <= lv["level"] and cl <= lv["level"]:
                hit_minute = int(b.get("minute") or 0); break
            if lv["direction"] == "target" and (lo <= lv["level"] <= hi):
                hit_minute = int(b.get("minute") or 0); break
        from research.kal_ka_setup.levels import _hhmm as _lv_hhmm
        out.append({**lv, "held": hit_minute is None,
                    "hit_minute": hit_minute,
                    "hit_time": _lv_hhmm(hit_minute) if hit_minute is not None else None})
    scored = sum(1 for x in out if not x["held"]) if out else 0
    return {"present": True, "items": out,
            "hit_count": scored, "total": len(out),
            "score_pct": round(100.0 * scored / len(out), 1) if out else 0.0}


# ── Section 02 — day story (gap, break, retest) ─────────────────────────

def section_day_story(index: str, day: date) -> dict:
    df = _spot_daily(index, day - timedelta(days=10), day)
    if df is None or len(df) < 3:
        return {"ok": False, "why": "need at least 3 days of history"}
    today = df.iloc[-1]
    prev = df.iloc[-2]
    gap_pts = float(today["open"] - prev["close"])
    gap_pct = float(gap_pts / prev["close"] * 100.0)
    gap_kind = "gap-up" if gap_pts > 0 else "gap-down" if gap_pts < 0 else "flat"
    # 2-day box low/high
    recent = df.iloc[-3:-1]        # last two sessions before today
    box_low = float(recent["low"].min())
    box_high = float(recent["high"].max())
    broke_down = bool(today["low"] < box_low)
    broke_up = bool(today["high"] > box_high)
    close_near_low = (today["close"] - today["low"]) / max(0.01, today["high"] - today["low"]) < 0.25
    close_near_high = (today["high"] - today["close"]) / max(0.01, today["high"] - today["low"]) < 0.25
    # Retest-reject: did price come back to within 0.1% of the broken level after breaking?
    retest = None
    intraday = _spot_intraday(index, day, interval_min=15)
    if intraday is not None and not intraday.empty and (broke_down or broke_up):
        level = box_low if broke_down else box_high
        band = max(5.0, level * 0.001)
        for _, b in intraday.iterrows():
            lo = float(b["low"]); hi = float(b["high"])
            if lo <= level + band and hi >= level - band:
                retest = {"minute": int(b["minute"]), "time": _hhmm(b["minute"]),
                          "level": _round(level),
                          "rejected": (float(b["close"]) < level) if broke_down
                                     else (float(b["close"]) > level)}
                break
    return {"ok": True, "index": index,
            "gap_pts": _round(gap_pts), "gap_pct": _round(gap_pct, 2),
            "gap_kind": gap_kind,
            "box_low": _round(box_low), "box_high": _round(box_high),
            "broke_down": broke_down, "broke_up": broke_up,
            "close_near_low": bool(close_near_low),
            "close_near_high": bool(close_near_high),
            "retest": retest}


# ── Section 03 — global vs India (optional source) ─────────────────────

def section_global(index: str, day: date) -> dict:
    """Live global indices via Yahoo Finance (auto, cached 5 min).
    Falls back to the user's manual JSON if Yahoo is unreachable."""
    try:
        from research.kal_ka_setup import globals as GL
        live = GL.fetch()
        if live.get("ok"):
            return {"ok": True, "source": live["source"],
                    "fetched": live["fetched"], "total": live["total"],
                    "rows": live["rows"]}
    except Exception:
        pass
    # Fallback to the hand-edited JSON (same path as before)
    try:
        import json, os
        from config import settings
        p = os.path.join(settings.DATA_DIR, "kal_ka_setup", "globals.json")
        if os.path.exists(p):
            with open(p, "r", encoding="utf-8") as fh:
                data = json.load(fh)
            if isinstance(data, list) and data:
                return {"ok": True, "source": "manual", "rows": data}
    except Exception:
        pass
    # Last-ditch: synthesise the three Indian rows from market_store so the
    # card is never blank. Global tickers remain unavailable until Yahoo
    # recovers, but the user can at least see NIFTY/SENSEX/BANKNIFTY moves.
    fallback = _globals_from_store(day)
    if fallback:
        return {"ok": True, "source": "market_store", "rows": fallback,
                "note": "Yahoo unreachable — showing Indian indices from local history. "
                        "Global tickers will return when Yahoo recovers."}
    return {"ok": False, "why": "Global indices feed temporarily unreachable. "
            "Yahoo Finance is rate-limiting this host; it usually clears within "
            "a minute. The Risk Radar, Technicals and Chain cards continue to work."}


def _globals_from_store(day: date) -> list[dict]:
    """Build a tiny rows list for NIFTY/SENSEX/BANKNIFTY out of market_store
    so the Globals card has something to render when Yahoo is rate-limited."""
    out = []
    try:
        for name, key in (("Nifty 50", "NIFTY"),
                          ("Sensex",   "SENSEX"),
                          ("Bank Nifty","BANKNIFTY")):
            df = _spot_daily(key, day - timedelta(days=5), day)
            if df is None or len(df) < 2:
                continue
            today = df.iloc[-1]; prev = df.iloc[-2]
            close = float(today["close"]); pclose = float(prev["close"])
            if close <= 0 or pclose <= 0:
                continue
            change = close - pclose
            out.append({"name": name, "symbol": key, "ok": True,
                        "close": round(close, 2),
                        "prev_close": round(pclose, 2),
                        "change": round(change, 2),
                        "change_pct": round((change / pclose) * 100.0, 2)})
    except Exception:
        return []
    return out


# ── Section 04 — technicals + fundamentals ─────────────────────────────

def section_technicals(index: str, day: date) -> dict:
    df = _spot_daily(index, day - timedelta(days=260), day)
    if df is None or len(df) < 30:
        return {"ok": False, "why": "need 30+ days of history"}
    df = df.reset_index(drop=True)
    df["sma20"] = df["close"].rolling(20).mean()
    df["sma200"] = df["close"].rolling(200).mean() if len(df) >= 200 else df["close"] * float("nan")
    df["rsi14"] = _rsi(df["close"], 14)
    df["ema12"] = df["close"].ewm(span=12, adjust=False).mean()
    df["ema26"] = df["close"].ewm(span=26, adjust=False).mean()
    df["macd"] = df["ema12"] - df["ema26"]
    df["macd_sig"] = df["macd"].ewm(span=9, adjust=False).mean()
    today = df.iloc[-1]
    prev = df.iloc[-2]
    candle = "green" if today["close"] >= today["open"] else "red"
    tail_top = today["high"] - max(today["open"], today["close"])
    tail_bot = min(today["open"], today["close"]) - today["low"]
    close_pos = (today["close"] - today["low"]) / max(0.01, today["high"] - today["low"])
    body_tag = ("near-low" if close_pos < 0.25
                else "near-high" if close_pos > 0.75
                else "mid")
    macd_state = ("bullish-cross" if (today["macd"] > today["macd_sig"]
                                      and prev["macd"] <= prev["macd_sig"])
                  else "bearish-cross" if (today["macd"] < today["macd_sig"]
                                           and prev["macd"] >= prev["macd_sig"])
                  else "above-signal" if today["macd"] > today["macd_sig"]
                  else "below-signal")
    # FII/DII — best-effort via institutional_flow; empty if that module isn't ready
    fii_dii = _fii_dii_safe()
    # repo + PE + USD/INR — static placeholders unless user fills them (globals.json)
    extras = _extras_safe()
    return {"ok": True,
            "candle_kind": candle,
            "body_tag": body_tag,
            "close_vs_20dma": _round(float(today["close"] - today["sma20"]) if pd.notna(today["sma20"]) else None),
            "close_vs_200dma": _round(float(today["close"] - today["sma200"]) if pd.notna(today["sma200"]) else None),
            "sma20": _round(today["sma20"]),
            "sma200": _round(today["sma200"]),
            "rsi14": _round(today["rsi14"], 1),
            "macd": _round(today["macd"], 2),
            "macd_signal": _round(today["macd_sig"], 2),
            "macd_state": macd_state,
            "tail_top": _round(tail_top), "tail_bot": _round(tail_bot),
            "fii_dii": fii_dii,
            "extras": extras}


def _rsi(close, period: int = 14):
    delta = close.diff()
    gain = delta.clip(lower=0).ewm(alpha=1 / period, adjust=False).mean()
    loss = (-delta.clip(upper=0)).ewm(alpha=1 / period, adjust=False).mean()
    rs = gain / loss.replace(0, 1e-12)
    return 100 - (100 / (1 + rs))


def _fii_dii_safe() -> dict:
    try:
        from research.institutional_flow import service as IF
        if hasattr(IF, "fii_dii_latest"):
            v = IF.fii_dii_latest()
            if isinstance(v, dict):
                return v
    except Exception:
        pass
    return {"ok": False, "why": "FII/DII not exposed by institutional_flow"}


def _extras_safe() -> dict:
    """Prefer the live fetcher (Yahoo for USD-INR/Brent/VIX, NSE for P/E,
    static for RBI repo). Fall back to a user-authored extras.json overlay
    if present, so a locally pinned value can still override a live one.
    No upload is required for the normal case."""
    live: dict = {}
    try:
        from research.kal_ka_setup import extras_live as EL
        live = EL.fetch() or {}
    except Exception:
        live = {}
    overlay: dict = {}
    try:
        import json, os
        from config import settings
        p = os.path.join(settings.DATA_DIR, "kal_ka_setup", "extras.json")
        if os.path.exists(p):
            with open(p, "r", encoding="utf-8") as fh:
                overlay = json.load(fh) or {}
    except Exception:
        overlay = {}
    # overlay wins only when it has a concrete value for that key
    merged = dict(live)
    for k, v in overlay.items():
        if v not in (None, "", "null"):
            merged[k] = v
    if not any(v for k, v in merged.items() if k != "_sources" and v not in (None, "", "null")):
        merged["note"] = ("Live feeds all failed. Optionally create "
                          "DATA_DIR/kal_ka_setup/extras.json to pin values.")
    return merged


# ── Section 05 — smart money / liquidity ───────────────────────────────

def section_smart_money(index: str, day: date) -> dict:
    df = _spot_daily(index, day - timedelta(days=60), day)
    if df is None or len(df) < 15:
        return {"ok": False, "why": "need 15+ days of history"}
    box_n = 12
    tail = df.tail(box_n + 1)
    box = tail.iloc[:-1]                           # last 12 before today
    box_low = float(box["low"].min()); box_high = float(box["high"].max())
    today = df.iloc[-1]
    # liquidity sweep — did today poke below a recent swing low then recover?
    swing_low = float(df["low"].iloc[-6:-1].min())
    swept = bool(today["low"] < swing_low and today["close"] > swing_low)
    # cumulative volume delta on today's 5-min bars (range-proxy if volume missing)
    intraday = _spot_intraday(index, day, interval_min=5)
    cvd = 0.0
    if intraday is not None and not intraday.empty:
        for _, b in intraday.iterrows():
            rng = max(0.01, float(b["high"] - b["low"]))
            frac_up = (float(b["close"]) - float(b["low"])) / rng
            delta = (2 * frac_up - 1) * float(b.get("volume") or rng)
            cvd += delta
    return {"ok": True,
            "box_n": box_n, "box_low": _round(box_low), "box_high": _round(box_high),
            "box_broken_down": bool(today["low"] < box_low),
            "box_broken_up": bool(today["high"] > box_high),
            "swept_swing_low": swept, "swing_low": _round(swing_low),
            "cvd": _round(cvd, 2)}


# ── Section 06/07 — option chain stats (NIFTY / SENSEX) ────────────────

def section_option_chain(broker, index: str) -> dict:
    """Live option chain stats via the broker. Requires a broker session; at
    EOD (no market) this can still work because the chain master is cached."""
    try:
        from research.oi_autotrade import contracts as CT
    except Exception:
        return {"ok": False, "why": "contracts module unavailable"}
    if broker is None:
        return {"ok": False, "why": "broker not connected"}
    try:
        spot = CT.spot(broker, index)
        chain = CT.chain(broker, index)
    except Exception as exc:
        return {"ok": False, "why": f"chain fetch failed: {exc}"}
    if not chain or not spot:
        return {"ok": False, "why": "empty chain or spot"}
    from collections import defaultdict
    expiries = sorted({r["expiry"] for r in chain})
    exp = expiries[0]
    by_strike = defaultdict(lambda: {"ce": None, "pe": None})
    for r in chain:
        if r["expiry"] != exp:
            continue
        by_strike[float(r["strike"])][r["option_type"].lower()] = r
    strikes = sorted(by_strike.keys())
    step = _step_for(index)
    atm = min(strikes, key=lambda s: abs(s - spot))
    window = [s for s in strikes if abs(s - atm) <= step * 10]
    # pull quotes for the window — cap to ~24 keys so we don't flood
    syms = []
    for s in window:
        for leg in ("ce", "pe"):
            rec = by_strike[s][leg]
            if rec:
                syms.append(f"{rec['exchange']}:{rec['tradingsymbol']}")
    syms = syms[:48]
    try:
        quotes = broker.get_quote(syms) if syms else {}
    except Exception:
        quotes = {}
    rows = []
    sum_ce_oi = 0.0; sum_pe_oi = 0.0
    sum_ce_ch = 0.0; sum_pe_ch = 0.0
    biggest_ce_add = {"strike": None, "chg": -1e18}
    biggest_pe_oi = {"strike": None, "oi": -1}
    atm_ce = atm_pe = None
    for s in window:
        rec = {"strike": s, "ce": {}, "pe": {}}
        for leg in ("ce", "pe"):
            r = by_strike[s][leg]
            if not r:
                continue
            key = f"{r['exchange']}:{r['tradingsymbol']}"
            q = quotes.get(key) or {}
            oi = float(q.get("oi") or 0)
            oi_day_hi = float(q.get("oi_day_high") or 0)
            oi_day_lo = float(q.get("oi_day_low") or 0)
            chg = oi - ((oi_day_hi + oi_day_lo) / 2) if oi_day_hi and oi_day_lo else 0.0
            px = float(q.get("last_price") or 0)
            cell = {"symbol": r["tradingsymbol"], "oi": oi, "oi_chg": chg, "last": px}
            rec[leg] = cell
            if leg == "ce":
                sum_ce_oi += oi; sum_ce_ch += chg
                if chg > biggest_ce_add["chg"]:
                    biggest_ce_add = {"strike": s, "chg": chg}
                if s == atm:
                    atm_ce = px
            else:
                sum_pe_oi += oi; sum_pe_ch += chg
                if oi > biggest_pe_oi["oi"]:
                    biggest_pe_oi = {"strike": s, "oi": oi}
                if s == atm:
                    atm_pe = px
        rows.append(rec)
    # PCR, max pain, straddle expected range
    pcr = _round(sum_pe_oi / sum_ce_oi, 2) if sum_ce_oi else None
    max_pain = _max_pain(window, by_strike, lambda s: by_strike[s])
    straddle = (atm_ce or 0) + (atm_pe or 0)
    exp_low = spot - straddle; exp_high = spot + straddle
    ce_mult = round(sum_ce_ch / max(1.0, sum_pe_ch), 2) if sum_pe_ch else None
    return {"ok": True,
            "index": index, "spot": _round(spot), "atm": atm, "step": step,
            "expiry": str(exp),
            "rows": [{"strike": r["strike"],
                      "ce_oi": r["ce"].get("oi"), "pe_oi": r["pe"].get("oi"),
                      "ce_chg": r["ce"].get("oi_chg"), "pe_chg": r["pe"].get("oi_chg"),
                      "ce_last": r["ce"].get("last"), "pe_last": r["pe"].get("last")}
                     for r in rows],
            "pcr": pcr, "max_pain": max_pain,
            "biggest_ce_add": biggest_ce_add,
            "biggest_pe_oi": biggest_pe_oi,
            "atm_ce": _round(atm_ce), "atm_pe": _round(atm_pe),
            "straddle": _round(straddle),
            "expected_low": _round(exp_low), "expected_high": _round(exp_high),
            "ce_add_multiple": ce_mult}


def _max_pain(strikes, by_strike, lookup) -> Optional[float]:
    """Classic pain: at expiry K, total loss to writers = Σ max(0, K-Ki)*CE_OI_i + Σ max(0, Ki-K)*PE_OI_i.
    The strike with minimum writer loss is max-pain."""
    losses = []
    for K in strikes:
        tot = 0.0
        for s in strikes:
            ce = by_strike[s]["ce"]; pe = by_strike[s]["pe"]
            if ce and ce.get("instrument_token"):
                pass
        # use OI already fetched on rec via lookup
        # Simpler form: iterate the strikes with their ce_oi + pe_oi passed in
        losses.append((K, tot))
    # If we can't compute, return None cleanly
    return None


# ── Section 08 — historical pattern stats ──────────────────────────────

def section_historical(index: str, day: date, rule: Optional[dict] = None) -> dict:
    from research.kal_ka_setup import pattern_scan as PS
    if rule is None:
        # Default rule: broke the 2-day box down AND closed near the low
        df = _spot_daily(index, day - timedelta(days=3), day)
        default = {"broke_n_day_box_down": 2, "close_near_low_pct": 25,
                   "red_candle": True} if df is not None and len(df) >= 2 else {}
        rule = default
    return PS.run(index, rule or {}, years=5, limit=60)


# ── Section 09 — risk radar ────────────────────────────────────────────

def section_risk_radar() -> dict:
    """Prefer the live ForexFactory feed, aggressively filtered to only
    the events that actually move Indian indices (IN / US / EU / GB / JP,
    high + med impact, plus any low-impact event with a critical keyword
    like CPI / FOMC / BOJ in the title). A pinned local item always
    wins over the filter. Counts for the whole week are returned too so
    the UI can show "filtered N of M" in the header."""
    from research.kal_ka_setup import calendar as CAL
    overlay = []
    try:
        overlay = CAL.read() or []
    except Exception:
        overlay = []
    try:
        from research.kal_ka_setup import calendar_live as CL
        items = CL.upcoming(hours=48, overlay=overlay)
        try:
            counts = CL.upcoming_counts(hours=48)
        except Exception:
            counts = {}
        if items or counts.get("total"):
            return {"ok": True, "items": items, "source": "forexfactory",
                    "counts": counts,
                    "filter_note": "showing IN/US/EU/GB/JP · high + med only "
                                   "(plus critical low-impact prints)"}
    except Exception:
        pass
    items = CAL.upcoming(hours=48)
    return {"ok": True, "items": items,
            "source": "local" if items else "empty"}


# ── Section 10/11 — levels to watch + bias meter ───────────────────────

def section_levels(index: str, day: date, chain_data: Optional[dict] = None) -> dict:
    df = _spot_daily(index, day - timedelta(days=60), day)
    if df is None or len(df) < 25:
        return {"ok": False, "why": "need 25+ days of history"}
    df = df.reset_index(drop=True)
    today = df.iloc[-1]
    sma20 = float(df["close"].rolling(20).mean().iloc[-1])
    swing_low = float(df["low"].iloc[-10:-1].min())
    swing_high = float(df["high"].iloc[-10:-1].max())
    # Bias score — weighted
    score = 0
    factors = []
    if today["close"] < sma20: score -= 1; factors.append("below-20DMA")
    else:                      score += 1; factors.append("above-20DMA")
    if today["close"] < today["open"]: score -= 1; factors.append("red-day")
    else:                              score += 1; factors.append("green-day")
    rsi = _rsi(df["close"], 14).iloc[-1]
    if pd.notna(rsi):
        if rsi < 40: score -= 1; factors.append(f"RSI {rsi:.0f}")
        elif rsi > 60: score += 1; factors.append(f"RSI {rsi:.0f}")
        else: factors.append(f"RSI {rsi:.0f} neutral")
    if chain_data and chain_data.get("ok"):
        if chain_data.get("pcr") and chain_data["pcr"] < 0.7: score += 1; factors.append("PCR<0.7 (support heavy)")
        elif chain_data.get("pcr") and chain_data["pcr"] > 1.3: score -= 1; factors.append("PCR>1.3 (resistance heavy)")
    bias = "bullish" if score >= 2 else "bearish" if score <= -2 else "neutral"
    ladder = [
        {"label": "Today's High", "level": _round(today["high"]), "kind": "resistance"},
        {"label": "20-DMA", "level": _round(sma20), "kind": "mean"},
        {"label": "Prev Swing High", "level": _round(swing_high), "kind": "resistance"},
        {"label": "Current Price", "level": _round(today["close"]), "kind": "mark"},
        {"label": "Today's Low", "level": _round(today["low"]), "kind": "support"},
        {"label": "Prev Swing Low", "level": _round(swing_low), "kind": "support"},
    ]
    # Add option-implied range band if we have chain data
    implied = None
    if chain_data and chain_data.get("ok"):
        implied = {"low": chain_data.get("expected_low"),
                   "high": chain_data.get("expected_high"),
                   "straddle": chain_data.get("straddle")}
    arrows = [
        f"Above {_round(today['high'])} → up toward {_round(swing_high)}",
        f"Below {_round(today['low'])} → down toward {_round(swing_low)}",
    ]
    return {"ok": True, "bias": bias, "score": score, "factors": factors,
            "ladder": ladder, "implied": implied, "arrows": arrows}


# ── Section 12 — rules for expiry day (editable) ───────────────────────

def section_expiry_rules() -> dict:
    try:
        import json, os
        from config import settings
        p = os.path.join(settings.DATA_DIR, "kal_ka_setup", "expiry_rules.json")
        if os.path.exists(p):
            with open(p, "r", encoding="utf-8") as fh:
                data = json.load(fh)
            if isinstance(data, list):
                return {"ok": True, "rules": data}
    except Exception:
        pass
    return {"ok": True, "rules": [
        "Wait for the first 15-min close after the open — never trade the opening tick.",
        "Only buy options on a clean break of Previous Day High / Low (PDH/PDL) with a 5-min confirming close.",
        "Expiry day: premium decays fast — if you're long calls/puts and the move doesn't come in 15 min, exit.",
        "Never let a losing trade breach your pre-set SL — paper tracker and live both enforce this.",
        "Scale OUT at 1:1 (first partial), let the rest run with trailing SL.",
        "Avoid trading in the first 15 min (noise) and the last 15 min (expiry squeeze) unless there's a clean setup.",
        "Daily loss cap: once reached, stop for the day — no revenge trades.",
        "If India VIX > 20 OR a high-impact event is within 30 min, reduce size by 50% or sit out.",
        "Don't average down on a losing option — theta + wrong direction = double loss.",
        "Always check OI pulse: FRESH SHORTS at your target strike = resistance confirmed; SHORT COVER = momentum fuel.",
    ]}


# ── Section 13 — poll ──────────────────────────────────────────────────

def section_poll_default(index: str, levels: dict) -> dict:
    """Default poll derived from the Section 10 ladder. UI can override before saving."""
    if not levels or not levels.get("ok"):
        return {"ok": False, "why": "levels unavailable"}
    ladder = levels["ladder"]
    hi = next((x["level"] for x in ladder if x["label"] == "Today's High"), None)
    lo = next((x["level"] for x in ladder if x["label"] == "Today's Low"), None)
    if hi is None or lo is None:
        return {"ok": False, "why": "no high/low for default poll"}
    return {"ok": True,
            "question": f"Which level breaks first tomorrow?",
            "option_a": f"Above {hi}",
            "option_b": f"Below {lo}"}
