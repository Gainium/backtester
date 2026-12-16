---
bump: patch
section: Fixed
---
- Backtests: when a stop-bot indicator stops the bot at a candle's open, an ASAP or timer deal no longer opens in that same candle. Before, that deal was closed at a price from before its own entry.
