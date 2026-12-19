---
bump: minor
section: Added
---
- DCA: `profitSplitBase` keeps a share of the take profit in the base asset and takes the rest in quote, in one closing order. The kept amount is rounded down to the pair's lot step, and a deal closed at a loss keeps nothing
