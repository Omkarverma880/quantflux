"""Gap + Score + 5-min ORB — spot-signal strategy with EOD exit.

Independent instances per index (NIFTY, SENSEX, BANKNIFTY). Reads score
from the OI bias tape (same source the Auto Trade desk uses) and prices
from market_store (history) + broker.get_quote (live). Order placement
mirrors Auto Trade's safety model: PENDING_ENTRY row committed before the
broker call, idempotent by tag, hold-gated square-off at 15:15.

Nothing in OI Lab, Auto Trade, Scalper, Kal Ka Setup or Aaj Ka Setup is
modified. This is a brand-new package.
"""
