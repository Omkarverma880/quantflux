"""
Option greeks for a single strike — Black-Scholes, Indian-rate defaults.

Pure math, no I/O. IV is taken from the broker quote when present; otherwise
backed out from the mid-price using a simple bisection, or inferred from the
ATM straddle's expected-move when nothing else is available.

Returned numbers (per 1 unit, not per lot):
    delta           ≈ change in premium per ₹1 spot move
    gamma           ≈ change in delta per ₹1 spot move
    theta           ₹ per calendar day (negative for buyers)
    theta_per_hour  ₹ per trading hour (6.25h/day), negative
    vega            ₹ per 1% absolute change in IV
    iv              implied vol used, as a decimal (0.14 = 14%)
    source          'broker_quote' | 'solved' | 'straddle_estimate' | None

For the "theta burn" display we also return
    theta_burn_inr_per_hour  ₹/hour at a given lot size (positive magnitude).
"""
from __future__ import annotations

import math
from typing import Optional

RISK_FREE_RATE = 0.065          # India 10y proxy; used only in BS, small sensitivity
TRADING_HOURS_PER_DAY = 6.25    # 09:15–15:30 = 6h15m


def _norm_cdf(x: float) -> float:
    return 0.5 * (1.0 + math.erf(x / math.sqrt(2.0)))


def _norm_pdf(x: float) -> float:
    return math.exp(-0.5 * x * x) / math.sqrt(2.0 * math.pi)


def _T_years(dte_days: int, mins_to_expiry: Optional[int] = None) -> float:
    """Fractional-year time to expiry. For same-day expiry a minute-resolution
    T avoids a zero that would blow up d1."""
    if mins_to_expiry is not None and mins_to_expiry > 0:
        return max(mins_to_expiry, 1) / (365.0 * 24.0 * 60.0)
    return max(dte_days, 0.5) / 365.0


def bs_price(side: str, S: float, K: float, T: float, iv: float, r: float = RISK_FREE_RATE) -> float:
    """Black-Scholes price (European). side = 'CE' or 'PE'."""
    if iv <= 0 or T <= 0 or S <= 0 or K <= 0:
        return max(0.0, (S - K) if side == "CE" else (K - S))
    d1 = (math.log(S / K) + (r + 0.5 * iv * iv) * T) / (iv * math.sqrt(T))
    d2 = d1 - iv * math.sqrt(T)
    if side == "CE":
        return S * _norm_cdf(d1) - K * math.exp(-r * T) * _norm_cdf(d2)
    return K * math.exp(-r * T) * _norm_cdf(-d2) - S * _norm_cdf(-d1)


def bs_greeks(side: str, S: float, K: float, T: float, iv: float,
              r: float = RISK_FREE_RATE) -> dict:
    """Delta, gamma, theta (per DAY), vega (per 1% IV)."""
    if iv <= 0 or T <= 0 or S <= 0 or K <= 0:
        return {"delta": None, "gamma": None, "theta": None, "vega": None}
    sqrtT = math.sqrt(T)
    d1 = (math.log(S / K) + (r + 0.5 * iv * iv) * T) / (iv * sqrtT)
    d2 = d1 - iv * sqrtT
    pdf_d1 = _norm_pdf(d1)
    if side == "CE":
        delta = _norm_cdf(d1)
        theta_year = (-S * pdf_d1 * iv / (2 * sqrtT)
                      - r * K * math.exp(-r * T) * _norm_cdf(d2))
    else:
        delta = -_norm_cdf(-d1)
        theta_year = (-S * pdf_d1 * iv / (2 * sqrtT)
                      + r * K * math.exp(-r * T) * _norm_cdf(-d2))
    gamma = pdf_d1 / (S * iv * sqrtT)
    vega_per_decimal = S * pdf_d1 * sqrtT
    return {
        "delta": delta,
        "gamma": gamma,
        "theta": theta_year / 365.0,      # per calendar day
        "vega": vega_per_decimal / 100.0, # per 1% absolute IV change
    }


def solve_iv(side: str, premium_mid: float, S: float, K: float, T: float,
             r: float = RISK_FREE_RATE, tol: float = 1e-3, max_iter: int = 60) -> Optional[float]:
    """Bisect for IV given a target premium. Returns None if no bracket."""
    if premium_mid is None or premium_mid <= 0 or T <= 0:
        return None
    lo, hi = 0.005, 3.0
    p_lo = bs_price(side, S, K, T, lo, r)
    p_hi = bs_price(side, S, K, T, hi, r)
    if not (p_lo - 1e-6 <= premium_mid <= p_hi + 1e-6):
        return None
    for _ in range(max_iter):
        mid = (lo + hi) / 2
        p_mid = bs_price(side, S, K, T, mid, r)
        if abs(p_mid - premium_mid) < tol:
            return mid
        if p_mid < premium_mid:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2


def iv_from_straddle(spot: float, straddle_price: float, T_years: float) -> Optional[float]:
    """Crude but useful IV fallback: for ATM, straddle ≈ S · σ · √(2T/π) (Brenner-Subrahmanyam).
    Rearranged for σ."""
    if spot <= 0 or straddle_price is None or straddle_price <= 0 or T_years <= 0:
        return None
    try:
        return straddle_price / (spot * math.sqrt(2.0 * T_years / math.pi))
    except Exception:
        return None


def compute(side: str, spot: float, strike: float, premium: Optional[float],
            dte_days: int, iv_hint: Optional[float] = None,
            straddle_price: Optional[float] = None,
            lot_size: Optional[int] = None,
            mins_to_expiry: Optional[int] = None) -> dict:
    """One-shot: resolve IV from the best available source, then compute greeks.

    Preference for IV:
        1) broker-supplied IV (``iv_hint``) if plausible (0.01 < iv < 3)
        2) back out from the premium mid-price by bisection
        3) crude estimate from the ATM straddle price

    When no IV can be found at all, returns a dict with greeks=None so the
    caller can print '—' rather than fabricate numbers.
    """
    T = _T_years(dte_days, mins_to_expiry)
    iv = None; source = None
    if iv_hint is not None and 0.01 < float(iv_hint) < 3:
        iv = float(iv_hint); source = "broker_quote"
    elif premium is not None and premium > 0 and spot > 0 and strike > 0:
        solved = solve_iv(side, premium, spot, strike, T)
        if solved is not None:
            iv = solved; source = "solved"
    if iv is None and straddle_price is not None and spot > 0:
        iv = iv_from_straddle(spot, straddle_price, T)
        if iv is not None:
            source = "straddle_estimate"
    if iv is None:
        return {"ok": False, "why": "could not resolve IV",
                "delta": None, "gamma": None, "theta": None, "vega": None,
                "theta_per_hour": None, "theta_burn_inr_per_hour": None,
                "iv": None, "source": None,
                "T_years": T, "dte_days": int(dte_days)}

    g = bs_greeks(side, spot, strike, T, iv)
    theta_per_hr = (g["theta"] / TRADING_HOURS_PER_DAY) if g["theta"] is not None else None
    burn_inr_hr = None
    if theta_per_hr is not None and lot_size:
        burn_inr_hr = abs(theta_per_hr) * int(lot_size)
    return {"ok": True,
            "iv": round(iv, 4), "source": source,
            "delta": round(g["delta"], 3) if g["delta"] is not None else None,
            "gamma": round(g["gamma"], 5) if g["gamma"] is not None else None,
            "theta": round(g["theta"], 2) if g["theta"] is not None else None,
            "theta_per_hour": round(theta_per_hr, 2) if theta_per_hr is not None else None,
            "theta_burn_inr_per_hour": (round(burn_inr_hr, 0)
                                         if burn_inr_hr is not None else None),
            "vega": round(g["vega"], 2) if g["vega"] is not None else None,
            "T_years": T, "dte_days": int(dte_days), "lot_size": lot_size}
