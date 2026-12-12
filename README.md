# @gainium/backtester

A professional TypeScript backtesting engine for trading strategies, supporting DCA (Dollar Cost Averaging), Grid, and Hedge trading strategies with comprehensive performance analysis.

## Features

- 🚀 **High-Performance Backtesting** - Optimized for speed and accuracy
- 📈 **Multiple Strategy Types** - DCA, Grid, and Hedge trading strategies
- 📊 **Comprehensive Analysis** - Financial metrics, performance ratios, and risk analysis
- 🔧 **TypeScript Support** - Full type safety with comprehensive type definitions
- 📦 **Modular Architecture** - Easy to extend and customize
- 🧪 **Technical Indicators** - Integration with @gainium/indicators library

## Installation

```bash
npm install @gainium/backtester
```

## Quick Start

### DCA Strategy Backtesting

```typescript
import DCABacktesting from '@gainium/backtester/dist/dca'
import { DCABotSettings, ExchangeIntervals } from '@gainium/backtester/dist/types'

const settings: DCABotSettings = {
  // Your DCA strategy configuration
  interval: ExchangeIntervals.fiveM,
  // ... other settings
}

const backtester = new DCABacktesting(settings)

// Run backtest with your candle data
const results = await backtester.test(candleData)
console.log('Backtest Results:', results)
```

### Grid Strategy Backtesting

```typescript
import GridBacktesting from '@gainium/backtester/dist/grid'

const gridBacktester = new GridBacktesting({
  // Grid strategy configuration
  interval: ExchangeIntervals.oneM,
  // ... other settings
})

const results = await gridBacktester.test(candleData)
```

### Hedge Strategy Backtesting

```typescript
import HedgeBacktesting from '@gainium/backtester/dist/hedge'

const hedgeBacktester = new HedgeBacktesting({
  longSettings: { /* DCA settings for long side */ },
  shortSettings: { /* DCA settings for short side */ },
  sharedSettings: { /* Hedge-specific settings */ }
})

const results = await hedgeBacktester.test({
  long: longCandleData,
  short: shortCandleData
})
```

### Indicator data sources

An indicator can compute on another pair's or another exchange's candles:
set `sourceSymbol` (the exchange-native symbol) and optionally
`sourceExchange` (default: the bot's exchange) on the indicator. The source
is a signal only: its candles feed that indicator (and its MA-crossing /
second-oscillator child) and never set a price, fill an order or reach the
portfolio. A source equal to the traded pair on the bot's exchange is the
same as no source. Until the source has candles, the indicator has no value
and its condition is false.

A source is ignored where the indicator's value is used as a price or a
distance on the traded pair. `indicatorSourceAllowed(indicator, settings)`
(exported from the package entry) is that rule, for forms and validators.

Loading:

- `test()` with no bars loads each source series once through `loadData`:
  `loadData(sourceSymbol, base, quote, resolution, period, sourceExchange,
  index, total)`, where base / quote are the assets of a traded pair with the
  same symbol, else `''`. **Hosts must honour the `exchange` argument.**
- `test(bars, updateProgress, loadDataCallBack, sourceBars)` with bars: pass
  the source candles as `sourceBars`, one `{ key, interval, bar }` per entry
  of `backtester.getSourceSeries()` (each gives `key`, `symbol`, `exchange`,
  `interval` and the warm-up `countBack`). Without `sourceBars` the sourced
  conditions stay false.
- Hedge: `test({ long, short, longSource, shortSource })`.

## Strategy Types

### DCA (Dollar Cost Averaging)
- Time-based or indicator-based entry conditions
- Multiple DCA order levels
- Dynamic position sizing
- Take profit and stop loss management

### Grid Trading
- Price range-based grid setup
- Automatic buy/sell orders at grid levels
- Profit taking on grid completion
- Configurable grid spacing and levels

### Hedge Trading
- Combined long and short DCA strategies
- Risk management across both sides
- Correlation-based position sizing
- Advanced portfolio analysis

## API Documentation

### Core Classes

- `DCABacktesting` - DCA strategy backtesting engine
- `GridBacktesting` - Grid strategy backtesting engine  
- `HedgeBacktesting` - Hedge strategy backtesting engine
- `Backtesting` - Base class for all backtesting engines

### Result Types

- `DCABacktestingResult` - Comprehensive DCA backtest results
- `GridBacktestingResult` - Grid strategy performance metrics
- `HedgeBacktestingResult` - Hedge strategy analysis

## Project Structure

```
src/
├── index.ts          # Main exports
├── types.ts          # Type definitions
├── dca/             # DCA backtesting implementation
├── grid/            # Grid backtesting implementation
├── hedge/           # Hedge backtesting implementation
└── helper/          # Utility functions
```

## Requirements

- Node.js 16+
- TypeScript 4.5+
- @gainium/indicators (peer dependency)

## Version History

See [CHANGELOG.md](CHANGELOG.md) for detailed version history and release notes.

## License

Private - Gainium Trading Platform

## Support

For support and documentation, visit the Gainium platform or contact the development team.