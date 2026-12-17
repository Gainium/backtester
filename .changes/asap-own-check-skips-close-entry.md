---
bump: patch
section: Fixed
---

- Backtests: with an ASAP start, a deal opened at a candle's close is no longer checked against that same candle by the ASAP start itself (the first candle, and an extra deal opened while another is open); its first take-profit, stop-loss and DCA check is on the next candle.
