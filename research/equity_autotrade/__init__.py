"""Equity Auto Trade — paper-by-default intraday cash-equity engine driven by Equity X-Ray scores.

Isolation contract: no OI Lab, Scalper, Auto Trade (options), Gap+Score+ORB, X-Ray 2.0, or
Kal Ka Setup module is touched. This module only reads equity_score ticks + the user's
watchlist, and writes to its own tables.
"""
