import { after, before, describe, it } from 'mocha'
import { expect } from 'chai'

import DCABacktesting from '../src/dca'
import HedgeBacktesting from '../src/hedge'
import { indicatorSourceAllowed, indicatorSourceKey } from '../src'
import type { IndicatorSourceBars } from '../src'
import { StrategyContextManager } from '../src/dca/strategy/context'
import {
  CloseConditionEnum,
  DCAConditionEnum,
  ExchangeEnum,
  ExchangeIntervals,
  IndicatorAction,
  IndicatorEnum,
  IndicatorSection,
  IndicatorStartConditionEnum,
  IndicatorsLogicEnum,
  ScaleDcaTypeEnum,
  StartConditionEnum,
  StrategyEnum,
  tvIntervalMap,
} from '../src/types'
import type {
  DCABacktestingResult,
  DCABotSettings,
  FullBar,
  Symbols,
} from '../src/types'
import { aggregate } from './helpers/indicatorGoldenHarness'
import {
  base,
  fingerprint,
  FROM,
  HOUR,
  normalise,
  one,
  two,
  wave,
} from './helpers/singlePositionHarness'

/**
 * Spec 419 §6 — an indicator can compute on another pair's or exchange's
 * candles. The source series is loaded apart from the traded candles, feeds
 * only the indicators that read it, and never sets a price or fills an
 * order.
 */

const { oneH, fourH } = ExchangeIntervals
const { lt, gt } = IndicatorStartConditionEnum
const { startDeal, closeDeal } = IndicatorAction

const N = 900
const LEAD = 60
const SRC = 'SRCUSDT'

type Source = { sourceSymbol?: string; sourceExchange?: ExchangeEnum }

const rsi = (
  id: string,
  action: IndicatorAction,
  condition: IndicatorStartConditionEnum,
  value: string,
  extra: Record<string, unknown> = {},
) =>
  ({
    type: IndicatorEnum.rsi,
    indicatorLength: 14,
    indicatorValue: value,
    indicatorCondition: condition,
    indicatorInterval: oneH,
    indicatorAction: action,
    groupId: `g-${action}`,
    uuid: `u-${id}`,
    ...(action === closeDeal ? { section: IndicatorSection.tp } : {}),
    ...extra,
  }) as never

const settingsWith = (
  symbols: Symbols[],
  start: Source,
  close: Source = start,
  start4h: Source = start,
): DCABotSettings =>
  ({
    ...base,
    pair: symbols.map((s) => s.pair),
    startCondition: StartConditionEnum.ti,
    useSl: false,
    useTp: true,
    tpPerc: '1.5',
    dealCloseCondition: CloseConditionEnum.techInd,
    maxNumberOfOpenDeals: '2',
    indicators: [
      rsi('s1', startDeal, lt, '45', start),
      rsi('s4', startDeal, gt, '20', {
        ...start4h,
        indicatorInterval: fourH,
        indicatorLength: 7,
      }),
      rsi('c1', closeDeal, gt, '60', close),
    ],
    indicatorGroups: [
      {
        id: `g-${startDeal}`,
        logic: IndicatorsLogicEnum.and,
        action: startDeal,
      },
      {
        id: `g-${closeDeal}`,
        logic: IndicatorsLogicEnum.and,
        action: closeDeal,
        section: IndicatorSection.tp,
      },
    ],
  }) as never

let runNo = 0

const make = (
  symbols: Symbols[],
  settings: DCABotSettings,
  useFile: boolean,
): DCABacktesting => {
  StrategyContextManager.setActiveContext(`indicator-source-${++runNo}`)
  return new DCABacktesting({
    exchange: ExchangeEnum.binance,
    symbols,
    interval: oneH,
    userFee: 0.001,
    prices: symbols.map((s) => ({ symbol: s.pair, price: 100 })),
    balances: [{ asset: 'USDT', free: '1000000', locked: '0' }] as never,
    from: FROM + LEAD * HOUR,
    to: FROM + N * HOUR,
    combo: false,
    settings,
    fullResult: true,
    ...(useFile ? { useFile: true } : {}),
  } as never)
}

const byTime = (bars: FullBar[]) =>
  [...bars].sort((a, b) =>
    a.time === b.time
      ? `${a.symbol}`.localeCompare(`${b.symbol}`)
      : a.time - b.time,
  )

const sorted = (r: DCABacktestingResult) => {
  r.deals.sort((a, b) =>
    a.startTime === b.startTime
      ? `${a.symbol.pair}`.localeCompare(`${b.symbol.pair}`)
      : a.startTime - b.startTime,
  )
  return r
}

/** Every bar's prices times `k`, under another pair name. */
const scaled = (bars: FullBar[], symbol: string, k: number): FullBar[] =>
  bars.map((b) => ({
    ...b,
    symbol,
    open: b.open * k,
    high: b.high * k,
    low: b.low * k,
    close: b.close * k,
  }))

type Market = {
  symbols: Symbols[]
  /** 1h bars of the traded pairs (whole history) */
  traded: FullBar[]
  /** 1h bars of each source, by `pair@exchange` */
  sources: Map<string, FullBar[]>
}

const lowest = (bars: FullBar[]) =>
  bars.filter((b) => b.time >= FROM + LEAD * HOUR)

/** Memory mode: bars and source bars handed over by the host. */
async function runFromMemory(
  m: Market,
  settings: DCABotSettings,
): Promise<DCABacktestingResult> {
  const bt = make(m.symbols, settings, false)
  const sourceBars: IndicatorSourceBars[] = bt.getSourceSeries().map((s) => {
    const raw = m.sources.get(`${s.symbol}@${s.exchange}`) ?? []
    return {
      key: s.key,
      interval: s.interval,
      bar: s.interval === oneH ? raw : aggregate(raw, s.interval),
    }
  })
  const data = [
    { bar: byTime(lowest(m.traded)), interval: oneH },
    { bar: byTime(aggregate(m.traded, fourH)), interval: fourH },
  ]
  return sorted(
    (await bt.test(
      data,
      undefined,
      undefined,
      sourceBars,
    )) as DCABacktestingResult,
  )
}

type LoadCall = {
  pair: string
  base: string
  quote: string
  exchange: ExchangeEnum
  resolution: string
}

/** File mode: everything loaded through `loadData`. */
async function runFromFile(
  m: Market,
  settings: DCABotSettings,
  calls: LoadCall[] = [],
): Promise<DCABacktestingResult> {
  const bt = make(m.symbols, settings, true)
  bt.loadData = async (pair, baseAsset, quote, resolution, _p, exchange) => {
    calls.push({ pair, base: baseAsset, quote, exchange, resolution })
    const traded = m.symbols.some((s) => s.pair === pair)
    const own =
      traded && exchange === ExchangeEnum.binance
        ? m.traded.filter((b) => b.symbol === pair)
        : (m.sources.get(`${pair}@${exchange}`) ?? [])
    const bars =
      resolution === tvIntervalMap[oneH]
        ? traded && exchange === ExchangeEnum.binance
          ? lowest(own)
          : own
        : aggregate(own, fourH)
    return bars.map(({ time, open, high, low, close, volume }) => ({
      time,
      open,
      high,
      low,
      close,
      volume,
    }))
  }
  return sorted((await bt.test()) as DCABacktestingResult)
}

/**
 * The result without its buy-and-hold figures. Memory and file mode pick the
 * buy-and-hold start candle differently (the first traded candle after the
 * start vs at it) with or without a source; that comes from the traded
 * series alone, and is not what these cases test.
 */
const withoutBuyAndHold = (r: DCABacktestingResult) => {
  const n = normalise(JSON.parse(JSON.stringify(r))) as Record<
    string,
    unknown
  > & { ratios?: Record<string, unknown> }
  delete n.buyAndHoldEquity
  if (n.ratios) delete n.ratios.buyAndHold
  return n
}

describe('indicator data source (spec 419)', () => {
  let prevTz: string | undefined
  before(() => {
    prevTz = process.env.TZ
    process.env.TZ = 'UTC'
  })
  after(() => {
    if (prevTz === undefined) delete process.env.TZ
    else process.env.TZ = prevTz
  })

  const tradedOne = wave(one.pair, N, 0, 100)
  const tradedTwo = wave(two.pair, N, 7, 60)
  // a source that moves differently from the traded pair
  const other = wave(SRC, N, 31, 40000)

  describe('indicatorSourceAllowed', () => {
    const ind = (
      indicatorAction: IndicatorAction,
      type = IndicatorEnum.rsi,
      section?: IndicatorSection,
    ) => ({ type, indicatorAction, section })

    it('allows a signal use', () => {
      expect(indicatorSourceAllowed(ind(startDeal), {})).to.equal(true)
      expect(
        indicatorSourceAllowed(ind(closeDeal, undefined, IndicatorSection.tp), {
          useTp: true,
          dealCloseCondition: CloseConditionEnum.techInd,
        }),
      ).to.equal(true)
      expect(
        indicatorSourceAllowed(ind(IndicatorAction.startDca), {
          useDca: true,
          dcaCondition: DCAConditionEnum.indicators,
        }),
      ).to.equal(true)
      expect(indicatorSourceAllowed(ind(IndicatorAction.stopBot), {})).to.equal(
        true,
      )
    })

    it('refuses risk-reward', () => {
      expect(
        indicatorSourceAllowed(ind(IndicatorAction.riskReward), {}),
      ).to.equal(false)
    })

    it('refuses the ATR/ADR scaling of DCA orders', () => {
      for (const scaleDcaType of [ScaleDcaTypeEnum.atr, ScaleDcaTypeEnum.adr]) {
        expect(
          indicatorSourceAllowed(ind(IndicatorAction.startDca), {
            useDca: true,
            scaleDcaType,
          }),
        ).to.equal(false)
        expect(
          indicatorSourceAllowed(ind(IndicatorAction.startDca), {
            useDca: true,
            dcaCondition: DCAConditionEnum.percentage,
            scaleDcaType,
          }),
        ).to.equal(false)
        // DCA off: no scaling
        expect(
          indicatorSourceAllowed(ind(IndicatorAction.startDca), {
            useDca: false,
            scaleDcaType,
          }),
        ).to.equal(true)
      }
    })

    it('refuses a dynamic TP and a dynamic SL, each on its own section', () => {
      const tp = ind(closeDeal, undefined, IndicatorSection.tp)
      const sl = ind(closeDeal, undefined, IndicatorSection.sl)
      const dynTp = {
        useTp: true,
        dealCloseCondition: CloseConditionEnum.dynamicAr,
      }
      const dynSl = {
        useSl: true,
        dealCloseConditionSL: CloseConditionEnum.dynamicAr,
      }
      expect(indicatorSourceAllowed(tp, dynTp)).to.equal(false)
      expect(indicatorSourceAllowed(sl, dynTp)).to.equal(true)
      expect(indicatorSourceAllowed(sl, dynSl)).to.equal(false)
      expect(indicatorSourceAllowed(tp, dynSl)).to.equal(true)
      expect(indicatorSourceAllowed(tp, { ...dynTp, useTp: false })).to.equal(
        true,
      )
      expect(indicatorSourceAllowed(sl, { ...dynSl, useSl: false })).to.equal(
        true,
      )
    })

    it('refuses the types with no candles', () => {
      for (const type of [
        IndicatorEnum.unpnl,
        IndicatorEnum.session,
        IndicatorEnum.bullBear,
        IndicatorEnum.ic,
      ]) {
        expect(indicatorSourceAllowed(ind(startDeal, type), {})).to.equal(false)
      }
    })
  })

  describe('indicatorSourceKey', () => {
    it('keys by symbol and exchange, the bot exchange by default', () => {
      expect(
        indicatorSourceKey(
          { sourceSymbol: SRC },
          one.pair,
          ExchangeEnum.binance,
        ),
      ).to.equal(`src:${SRC}@binance`)
      expect(
        indicatorSourceKey(
          { sourceSymbol: 'BTCUSD', sourceExchange: ExchangeEnum.bybitCoinm },
          one.pair,
          ExchangeEnum.binance,
        ),
      ).to.equal('src:BTCUSD@bybitInverse')
    })

    it('is undefined with no source or the bot pair on the bot exchange', () => {
      expect(indicatorSourceKey({}, one.pair, ExchangeEnum.binance)).to.equal(
        undefined,
      )
      expect(
        indicatorSourceKey(
          { sourceSymbol: one.pair, sourceExchange: ExchangeEnum.binance },
          one.pair,
          ExchangeEnum.binance,
        ),
      ).to.equal(undefined)
      // same pair on another exchange is a source
      expect(
        indicatorSourceKey(
          { sourceSymbol: one.pair, sourceExchange: ExchangeEnum.bybit },
          one.pair,
          ExchangeEnum.binance,
        ),
      ).to.equal(`src:${one.pair}@bybit`)
    })
  })

  describe('engine', () => {
    const sourced: Market = {
      symbols: [one],
      traded: tradedOne,
      sources: new Map([[`${SRC}@${ExchangeEnum.bybit}`, other]]),
    }
    const src: Source = {
      sourceSymbol: SRC,
      sourceExchange: ExchangeEnum.bybit,
    }

    it('gives the same result in memory and file mode', async function () {
      this.timeout(60000)
      const settings = settingsWith([one], src)
      const calls: LoadCall[] = []
      const memory = await runFromMemory(sourced, settings)
      const file = await runFromFile(sourced, settings, calls)
      expect(memory.deals.length).to.be.greaterThan(0)
      expect(withoutBuyAndHold(file)).to.deep.equal(withoutBuyAndHold(memory))

      // the source is loaded once per interval, from its own exchange, with
      // no assets (it is not a traded pair)
      const sourceCalls = calls.filter((c) => c.pair === SRC)
      expect(sourceCalls.map((c) => c.resolution).sort()).to.deep.equal(
        [tvIntervalMap[oneH], tvIntervalMap[fourH]].sort(),
      )
      for (const c of sourceCalls) {
        expect(c.exchange).to.equal(ExchangeEnum.bybit)
        expect(c.base).to.equal('')
        expect(c.quote).to.equal('')
      }
      // traded candles still come from the bot's exchange
      for (const c of calls.filter((x) => x.pair === one.pair)) {
        expect(c.exchange).to.equal(ExchangeEnum.binance)
      }
    })

    it('reads the source, not the traded pair', async function () {
      this.timeout(60000)
      const plain = await runFromMemory(sourced, settingsWith([one], {}))
      const withSource = await runFromMemory(sourced, settingsWith([one], src))
      expect(fingerprint(withSource).sha256).to.not.equal(
        fingerprint(plain).sha256,
      )
    })

    it('a source equal to the traded pair and exchange is no source', async function () {
      this.timeout(60000)
      const plain = settingsWith([one], {})
      const identity = settingsWith([one], {
        sourceSymbol: one.pair,
        sourceExchange: ExchangeEnum.binance,
      })
      const identityNoExchange = settingsWith([one], { sourceSymbol: one.pair })
      for (const run of [runFromMemory, runFromFile]) {
        const a = await run(sourced, plain)
        const b = await run(sourced, identity)
        const c = await run(sourced, identityNoExchange)
        expect(a.deals.length).to.be.greaterThan(0)
        expect(fingerprint(b)).to.deep.equal(fingerprint(a))
        expect(fingerprint(c)).to.deep.equal(fingerprint(a))
      }
    })

    it('source bars never set a price or fill an order', async function () {
      this.timeout(60000)
      // the traded pairs' own candles ×10,000 under the source's name: RSI
      // does not care about scale, so the signals are the traded pair's own
      // and the whole result must match a run with no source — any source
      // price leaking into a fill would show
      const market: Market = {
        symbols: [one, two],
        traded: [...tradedOne, ...tradedTwo],
        sources: new Map([
          [
            `${one.pair}@${ExchangeEnum.bybit}`,
            scaled(lowest(tradedOne), one.pair, 1e4),
          ],
        ]),
      }
      const plain = settingsWith([one, two], {})
      // only the 1h conditions are sourced: they read the source at the
      // same bar as the traded pair's own 1h candle
      const viaSource = settingsWith(
        [one],
        { sourceSymbol: one.pair, sourceExchange: ExchangeEnum.bybit },
        { sourceSymbol: one.pair, sourceExchange: ExchangeEnum.bybit },
        {},
      )
      const onlyOne: Market = { ...market, symbols: [one], traded: tradedOne }
      for (const run of [runFromMemory, runFromFile]) {
        const a = await run(onlyOne, settingsWith([one], {}))
        const b = await run(onlyOne, viaSource)
        expect(a.deals.length).to.be.greaterThan(0)
        expect(fingerprint(b)).to.deep.equal(fingerprint(a))
      }

      // two traded pairs, both reading the first one's candles on another
      // exchange at wildly higher prices: every fill stays on its own pair's
      // prices
      const both = settingsWith([one, two], {
        sourceSymbol: one.pair,
        sourceExchange: ExchangeEnum.bybit,
      })
      const range = (bars: FullBar[]) => [
        Math.min(...bars.map((b) => b.low)),
        Math.max(...bars.map((b) => b.high)),
      ]
      for (const run of [runFromMemory, runFromFile]) {
        const r = await run(market, both)
        expect(r.deals.length).to.be.greaterThan(0)
        expect(new Set(r.deals.map((d) => d.symbol.pair)).size).to.equal(2)
        for (const d of r.deals) {
          const [lo, hi] = range(
            d.symbol.pair === one.pair ? tradedOne : tradedTwo,
          )
          for (const p of [d.avgPrice, d.startPrice, d.closePrice ?? lo]) {
            expect(p).to.be.within(lo, hi)
          }
        }
      }
      // and the run with no source still trades as before
      expect(
        (await runFromMemory(market, plain)).deals.length,
      ).to.be.greaterThan(0)
    })

    it('a source with no candles yet keeps its condition false', async function () {
      this.timeout(60000)
      // the source starts trading after the run ends: no deal can open
      const late: Market = {
        ...sourced,
        sources: new Map([
          [
            `${SRC}@${ExchangeEnum.bybit}`,
            other.map((b) => ({ ...b, time: b.time + N * HOUR })),
          ],
        ]),
      }
      const settings = settingsWith([one], src, src, src)
      for (const run of [runFromMemory, runFromFile]) {
        expect((await run(late, settings)).deals.length).to.equal(0)
      }
    })

    it('ignores a source on a refused use', async function () {
      this.timeout(60000)
      // a risk-reward indicator never reads a source; the start is ASAP
      const s = {
        ...settingsWith([one], {}),
        startCondition: StartConditionEnum.asap,
        useRiskReward: true,
        indicators: [
          rsi('rr', IndicatorAction.riskReward, lt, '50', {
            ...src,
            type: IndicatorEnum.atr,
          }),
        ],
        indicatorGroups: [],
      } as never as DCABotSettings
      const bt = make([one], s, false)
      expect(bt.getSourceSeries()).to.deep.equal([])
      // …while the same indicator as a start condition does read it
      const allowed = make([one], settingsWith([one], src), false)
      expect(allowed.getSourceSeries().map((x) => x.key)).to.include(
        `src:${SRC}@bybit`,
      )
    })
  })
})

describe('indicator data source in hedge backtests (spec 419)', () => {
  const step = HOUR
  const hFrom = Date.UTC(2026, 0, 10)
  const hTo = hFrom + 20 * 24 * HOUR
  /** price of a pair; the source exchange prices it ×1,000 and phase-shifted */
  const px = (pair: string, exchange: ExchangeEnum, t: number) => {
    const k = t / HOUR + (pair === one.pair ? 0 : 37)
    return exchange === ExchangeEnum.bybit
      ? 1000 * (100 + 12 * Math.sin((k + 50) / 17))
      : 100 + 12 * Math.sin(k / 23) + 4 * Math.sin(k / 5)
  }
  const calls: { pair: string; exchange: ExchangeEnum }[] = []
  const load = async (
    pair: string,
    _b: string,
    _q: string,
    resolution: string,
    period: { from: number; to: number },
    exchange: ExchangeEnum,
  ) => {
    calls.push({ pair, exchange })
    const size = resolution === tvIntervalMap[fourH] ? 4 * step : step
    const out: Omit<FullBar, 'symbol'>[] = []
    for (
      let t = Math.ceil((period.from * 1000) / size) * size;
      t <= period.to * 1000;
      t += size
    ) {
      const open = px(pair, exchange, t)
      const close = px(pair, exchange, t + size)
      out.push({
        time: t,
        open,
        close,
        high: Math.max(open, close) * 1.001,
        low: Math.min(open, close) * 0.999,
        volume: 1000,
      })
    }
    return out
  }
  const legInput = (strategy: StrategyEnum) =>
    ({
      exchange: ExchangeEnum.binance,
      symbols: [one, two],
      interval: oneH,
      userFee: 0.001,
      prices: [one, two].map((s) => ({ symbol: s.pair, price: 100 })),
      balances: [{ asset: 'USDT', free: '1000000', locked: '0' }],
      from: hFrom,
      to: hTo,
      settings: {
        ...settingsWith([one, two], {
          sourceSymbol: one.pair,
          sourceExchange: ExchangeEnum.bybit,
        }),
        strategy,
        useDca: false,
      },
      fullResult: true,
    }) as never

  const deals = (r: DCABacktestingResult) =>
    r.deals.map((d) => `${d.symbol.pair} ${d.startTime} ${d.avgPrice}`).sort()

  it('a leg reads its source and trades like the same DCA bot alone', async function () {
    this.timeout(60000)
    StrategyContextManager.setActiveContext('indicator-source-hedge-alone')
    const alone = new DCABacktesting(legInput(StrategyEnum.long))
    alone.loadData = load as never
    const dca = (await alone.test()) as DCABacktestingResult

    calls.length = 0
    const hedge = new HedgeBacktesting({
      longSettings: legInput(StrategyEnum.long),
      shortSettings: legInput(StrategyEnum.short),
      sharedSettings: {
        useTp: false,
        tpPerc: '2',
        useSl: false,
        slPerc: '-2',
      } as never,
    })
    hedge.loadData = load as never
    const r = await hedge.test()
    expect(calls.some((c) => c.exchange === ExchangeEnum.bybit)).to.equal(true)
    expect(dca.deals.length).to.be.greaterThan(0)
    expect(deals(r!.longResult)).to.deep.equal(deals(dca))
    // every fill on the bot's own prices (≈ 100), never the source's (≈ 100,000)
    for (const d of [...r!.longResult.deals, ...r!.shortResult.deals]) {
      expect(d.avgPrice).to.be.below(200)
    }
  })

  it('a hedge with its own TP/SL feeds the source too', async function () {
    this.timeout(60000)
    calls.length = 0
    const hedge = new HedgeBacktesting({
      longSettings: legInput(StrategyEnum.long),
      shortSettings: legInput(StrategyEnum.short),
      sharedSettings: {
        useTp: true,
        tpPerc: '2',
        useSl: false,
        slPerc: '-2',
      } as never,
    })
    hedge.loadData = load as never
    const r = await hedge.test()
    expect(calls.some((c) => c.exchange === ExchangeEnum.bybit)).to.equal(true)
    const all = [...r!.longResult.deals, ...r!.shortResult.deals]
    expect(all.length).to.be.greaterThan(0)
    for (const d of all) {
      expect(d.avgPrice).to.be.below(200)
    }
  })
})
