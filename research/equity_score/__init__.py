"""
Equity X-Ray — per-stock bias score inspired by OI Lab's bias(), applied to equities.

A production-grade scorer that reads price / volume / institutional flow / delivery data
the app already fetches, and produces one number per stock per minute on the same
-100 .. +100 scale with the same label buckets as the OI Lab bias score.

Isolation contract:
    * No OI Lab, Scalper, Auto Trade, Gap+Score+ORB, X-Ray 2.0, Kal Ka Setup, or any other
      strategy module is edited. This package stands alone.
    * Reads ONLY from: the broker (quotes, historical, instruments), the already-cached
      institutional_flow data (bhavcopy delivery, FII/MF stock lists) via its public
      functions, and its own tables.
    * Writes ONLY to its own tables: equity_score_watchlist, equity_score_tick.
"""
