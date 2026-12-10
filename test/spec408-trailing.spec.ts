import { describe, it } from 'mocha'
import { expect } from 'chai'
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'

import {
  candlePath,
  entryTrailSide,
  levelReached,
  startTrail,
  stepProfitTrail,
  stepTrail,
} from '../src/helper/trailing'
import type { ProfitTrail, TrailSide } from '../src/helper/trailing'
import { DCAOrderTypeEnum, StrategyEnum } from '../src/types'
import type { DCABotSettings, FullBar } from '../src/types'
import {
  FROM,
  HOUR,
  fingerprint,
  normalise,
  one,
  run,
  wave,
} from './helpers/singlePositionHarness'

/**
 * Main-app spec 408 (trailing in the order execution block), backtester part
 * (§8). The parity fixtures are a COPY of main-app
 * `core/specs/408.trailing-fixtures.json`, the master; the bot engine runs
 * the same cases. The drift test below fails when the copy and a sibling
 * main-app checkout disagree.
 */

const FIXTURES = join(
  __dirname,
  'fixtures',
  'spec408',
  '408.trailing-fixtures.json',
)
const MASTER = join(
  __dirname,
  '..',
  '..',
  'main-app',
  'core',
  'specs',
  '408.trailing-fixtures.json',
)

type PriceCase = {
  name: string
  side: TrailSide
  d: number
  start: number
  path: number[]
  levels?: number[]
  times?: number[]
  expire_ms?: number
  on_expire?: 'cancel' | 'market'
  expected: {
    fireIndex: number | null
    triggerPrice: number | null
    best?: number
    levels?: number[]
    expiredAt?: number
    outcome?: 'cancel' | 'market'
  }
}
type ComboCase = {
  name: string
  kind: 'combo-pnl'
  tpPerc: number
  d: number
  path: number[]
  expected: { fireIndex: number | null; fireAt: number; peak: number }
}
type AnyCase = PriceCase | ComboCase

const cases = (
  JSON.parse(readFileSync(FIXTURES, 'utf8')) as { cases: AnyCase[] }
).cases
const isCombo = (c: AnyCase): c is ComboCase =>
  (c as ComboCase).kind === 'combo-pnl'
const priceCases = cases.filter((c): c is PriceCase => !isCombo(c))
const comboCases = cases.filter(isCombo)

const close = (a: number, b: number) =>
  Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b))

/** One-tick candles (O = H = L = C), one hour apart (spec §8.3). */
const ticks = (prices: number[]): FullBar[] =>
  prices.map((p, i) => ({
    time: FROM + i * HOUR,
    open: p,
    high: p,
    low: p,
    close: p,
    volume: 1000,
    symbol: one.pair,
  }))

describe('spec 408 — trailing fixtures (pure rule)', () => {
  it('the copy matches the main-app master when a checkout is beside this repo', function () {
    if (!existsSync(MASTER)) {
      this.skip()
    }
    expect(JSON.parse(readFileSync(FIXTURES, 'utf8'))).to.deep.equal(
      JSON.parse(readFileSync(MASTER, 'utf8')),
    )
  })

  it('has price cases and combo net-profit cases', () => {
    expect(priceCases.length).to.be.greaterThan(5)
    expect(comboCases.length).to.be.greaterThan(1)
  })

  for (const c of priceCases) {
    it(`${c.name}`, () => {
      const t0 = c.times?.[0] ?? 0
      let state = startTrail({
        side: c.side,
        d: c.d,
        price: c.start,
        now: t0,
        expireMs: c.expire_ms ?? 0,
      })
      let waiting: number[] = []
      const joinLevels = (price: number) => {
        c.levels?.forEach((l, i) => {
          if (levelReached(c.side, l, price) && !waiting.includes(i)) {
            waiting = [...waiting, i].sort((a, b) => a - b)
          }
        })
      }
      let fireIndex: number | null = null
      let expiredAt: number | null = null
      for (let i = 0; i < c.path.length; i++) {
        const price = c.path[i]
        joinLevels(price)
        const step = stepTrail(state, {
          side: c.side,
          d: c.d,
          price,
          now: c.times?.[i] ?? t0,
        })
        if (step.expired) {
          expiredAt = i
          if (c.on_expire === 'market') {
            fireIndex = i
          }
          break
        }
        state = step.state
        if (step.fired) {
          fireIndex = i
          break
        }
      }
      expect(fireIndex, 'fire index').to.equal(c.expected.fireIndex)
      if (c.expected.expiredAt !== undefined) {
        expect(expiredAt, 'expired at').to.equal(c.expected.expiredAt)
        expect(c.on_expire).to.equal(c.expected.outcome)
        return
      }
      expect(expiredAt).to.equal(null)
      if (c.expected.triggerPrice !== null) {
        expect(
          close(state.trigger, c.expected.triggerPrice),
          'trigger',
        ).to.equal(true)
      }
      if (c.expected.best !== undefined) {
        expect(close(state.best, c.expected.best), 'best').to.equal(true)
      }
      if (c.expected.levels) {
        expect(waiting).to.deep.equal(c.expected.levels)
      }
    })
  }

  for (const c of comboCases) {
    it(`${c.name} (net profit %)`, () => {
      let state: ProfitTrail | null = null
      let fireIndex: number | null = null
      for (let i = 0; i < c.path.length; i++) {
        const step = stepProfitTrail(state, {
          value: c.path[i],
          tpPerc: c.tpPerc,
          d: c.d,
        })
        state = step.state
        if (step.fired) {
          fireIndex = i
          break
        }
      }
      expect(fireIndex).to.equal(c.expected.fireIndex)
      expect(state).to.not.equal(null)
      expect(close((state as ProfitTrail).fireAt, c.expected.fireAt)).to.equal(
        true,
      )
      expect(close((state as ProfitTrail).peak, c.expected.peak)).to.equal(true)
    })
  }

  it('candle path: bull O→L→H→C, bear O→H→L→C', () => {
    expect(candlePath({ open: 2, high: 4, low: 1, close: 3 })).to.deep.equal([
      2, 1, 4, 3,
    ])
    expect(candlePath({ open: 3, high: 4, low: 1, close: 2 })).to.deep.equal([
      3, 4, 1, 2,
    ])
    expect(entryTrailSide(true)).to.equal('buy')
    expect(entryTrailSide(false)).to.equal('sell')
  })
})

const noExits = {
  useTp: true,
  tpPerc: '50',
  useSl: false,
  useDca: false,
} as Partial<DCABotSettings>

const entry = (d: number, extra: Record<string, unknown> = {}) => ({
  entryExecution: { mode: 'market', trail: true, trailPerc: d, ...extra },
})

describe('spec 408 — backtester on one-tick candles (§8.3)', () => {
  const entryCases = priceCases.filter(
    (c) => !c.levels && c.expire_ms === undefined,
  )
  for (const c of entryCases) {
    it(`base order: ${c.name}`, async () => {
      // the deal is due at bar 0 (ASAP, at its close = path[0] = start)
      const r = await run({
        name: `spec408-${c.name}`,
        symbols: [one],
        bars: ticks(c.path),
        userFee: 0,
        settings: {
          ...noExits,
          strategy: c.side === 'buy' ? StrategyEnum.long : StrategyEnum.short,
          ...entry(c.d),
        } as never,
      })
      if (c.expected.fireIndex === null) {
        expect(r.deals, 'no deal while the base order trails').to.have.length(0)
        return
      }
      expect(r.deals.length).to.be.greaterThan(0)
      const [d] = r.deals
      expect(d.startTime).to.equal(FROM + c.expected.fireIndex * HOUR)
      const bo = d.filledOrders.find((o) => o.type === DCAOrderTypeEnum.bo)
      expect(bo, 'base order filled').to.not.equal(undefined)
      expect(close(bo?.price ?? 0, c.expected.triggerPrice as number)).to.equal(
        true,
      )
    })
  }

  it('DCA orders: dca-join — levels 95/90 wait, fill together at the trigger', async () => {
    const c = priceCases.find((x) => x.name === 'dca-join') as PriceCase
    // base order at 100 (bar 0), then the fixture path from 95
    const r = await run({
      name: 'spec408-dca-join',
      symbols: [one],
      bars: ticks([100, ...c.path]),
      userFee: 0,
      settings: {
        useTp: true,
        tpPerc: '50',
        useSl: false,
        useDca: true,
        ordersCount: 3,
        activeOrdersCount: 3,
        step: '5',
        stepScale: '1',
        volumeScale: '1',
        dcaExecution: { mode: 'market', trail: true, trailPerc: c.d },
      } as never,
    })
    expect(r.deals).to.have.length(1)
    const [d] = r.deals
    const dca = d.filledOrders.filter((o) => o.type === DCAOrderTypeEnum.dca)
    expect(dca.map((o) => o.price)).to.deep.equal([
      c.expected.triggerPrice,
      c.expected.triggerPrice,
    ])
    // one bar for the base order, so fixture index i is bar i + 1
    expect(
      dca.every(
        (o) =>
          o.filledTime === FROM + ((c.expected.fireIndex as number) + 1) * HOUR,
      ),
    ).to.equal(true)
    // the 85 level was never reached: base order + two DCA orders
    expect(d.levels.complete).to.equal(3)
  })

  const ladder = {
    useTp: true,
    tpPerc: '50',
    useSl: false,
    useDca: true,
    ordersCount: 3,
    activeOrdersCount: 3,
    step: '5',
    stepScale: '1',
    volumeScale: '1',
    dcaExecution: { mode: 'market', trail: true, trailPerc: 1 },
  }

  it('DCA orders, short: levels above join, fire on the way down', async () => {
    // short from 100, levels 105/110/115; high 111 → trigger 109.89
    const r = await run({
      name: 'spec408-dca-short',
      symbols: [one],
      bars: ticks([100, 105, 108, 110, 111, 110.5, 110.1, 109.8]),
      userFee: 0,
      settings: { ...ladder, strategy: StrategyEnum.short } as never,
    })
    const dca = r.deals[0].filledOrders.filter(
      (o) => o.type === DCAOrderTypeEnum.dca,
    )
    expect(dca.map((o) => o.price)).to.deep.equal([109.89, 109.89])
    expect(dca[0].filledTime).to.equal(FROM + 7 * HOUR)
  })

  it('DCA orders inside one bear candle: join at the low, fire on low → close', async () => {
    // O 96 → H 96.5 → L 88.9 (95 and 90 join, best 88.9, trigger 89.789)
    // → C 90 fires
    const r = await run({
      name: 'spec408-dca-intrabar',
      symbols: [one],
      bars: [
        ...ticks([100]),
        {
          time: FROM + HOUR,
          open: 96,
          high: 96.5,
          low: 88.9,
          close: 90,
          volume: 1,
          symbol: one.pair,
        },
      ],
      userFee: 0,
      settings: ladder as never,
    })
    const dca = r.deals[0].filledOrders.filter(
      (o) => o.type === DCAOrderTypeEnum.dca,
    )
    expect(dca.map((o) => o.price)).to.deep.equal([89.789, 89.789])
  })

  it('DCA orders without trail fill at their levels (unchanged)', async () => {
    const c = priceCases.find((x) => x.name === 'dca-join') as PriceCase
    const r = await run({
      name: 'spec408-dca-plain',
      symbols: [one],
      bars: ticks([100, ...c.path]),
      userFee: 0,
      settings: {
        useTp: true,
        tpPerc: '50',
        useSl: false,
        useDca: true,
        ordersCount: 3,
        activeOrdersCount: 3,
        step: '5',
        stepScale: '1',
        volumeScale: '1',
      } as never,
    })
    const dca = r.deals[0].filledOrders.filter(
      (o) => o.type === DCAOrderTypeEnum.dca,
    )
    expect(dca.map((o) => o.price)).to.deep.equal([95, 90])
  })

  it('base order expiry, cancel: the entry is dropped at the first bar open past the limit', async () => {
    // due at bar 0; the clock starts at bar 1; 120 min → expires at bar 3's
    // open, before its price (99 and 98.5 never turned back 1 %). ASAP
    // looks for its next deal from bar 4 on: starts at 98 (bar 4's close),
    // 99.5 fires at 98.98 on bar 5.
    const r = await run({
      name: 'spec408-expire-cancel',
      symbols: [one],
      bars: ticks([100, 99, 98.5, 98.6, 98, 99.5]),
      userFee: 0,
      settings: {
        ...noExits,
        ...entry(1, { trailExpireMin: 120, trailOnExpire: 'cancel' }),
      } as never,
    })
    expect(r.deals).to.have.length(1)
    expect(r.deals[0].startTime).to.equal(FROM + 5 * HOUR)
    expect(r.deals[0].startPrice).to.equal(98.98)
  })

  it('base order expiry, market: the deal starts at that bar open', async () => {
    const r = await run({
      name: 'spec408-expire-market',
      symbols: [one],
      bars: ticks([100, 99, 98.5, 98.6, 98, 99.5]),
      userFee: 0,
      settings: {
        ...noExits,
        ...entry(1, { trailExpireMin: 60, trailOnExpire: 'market' }),
      } as never,
    })
    expect(r.deals[0].startTime).to.equal(FROM + 2 * HOUR)
    expect(r.deals[0].startPrice).to.equal(98.5)
  })

  it('a bar is walked on its candle path (low then high in a bull candle)', async () => {
    // after an ASAP start at 100: low 98 then high 99.6 fires at 98.98 in
    // that one bar
    const r = await run({
      name: 'spec408-intrabar',
      symbols: [one],
      bars: [
        ...ticks([100]),
        {
          time: FROM + HOUR,
          open: 99.5,
          low: 98,
          high: 99.6,
          close: 99.5,
          volume: 1,
          symbol: one.pair,
        },
      ],
      userFee: 0,
      settings: { ...noExits, ...entry(1) } as never,
    })
    // a bull candle with open = close is walked open → low → high → close
    expect(r.deals).to.have.length(1)
    expect(r.deals[0].startPrice).to.equal(98.98)
  })
})

describe('spec 408 — take profit / stop loss trailing match §3 (§8.1)', () => {
  it('trailing take profit: level = best × (1 − d), no fee in the distance', async () => {
    // avg 100, fee 0.1 %: arms at 100 × 1.012 = 101.2; best 105, level
    // 105 × 0.99 = 103.95; 104 does not close, 103.9 does, at 103.95
    const r = await run({
      name: 'spec408-ttp',
      symbols: [one],
      bars: ticks([100, 101, 103, 105, 104, 103.9, 103]),
      settings: {
        useTp: true,
        tpPerc: '1',
        trailingTp: true,
        trailingTpPerc: '1',
        useSl: false,
        useDca: false,
      } as never,
    })
    const [d] = r.deals
    expect(d.status).to.equal('closed')
    expect(d.closedTime).to.equal(FROM + 5 * HOUR)
    expect(d.closePrice).to.equal(103.95)
  })

  it('trailing stop loss: level = best × (1 + slPerc), no fee in the distance', async () => {
    const r = await run({
      name: 'spec408-tsl',
      symbols: [one],
      bars: ticks([100, 101, 99.5, 99, 98.97, 98]),
      settings: {
        useTp: true,
        tpPerc: '50',
        useSl: true,
        slPerc: '-2',
        trailingSl: true,
        useDca: false,
      } as never,
    })
    const [d] = r.deals
    expect(d.status).to.equal('closed')
    expect(d.closedTime).to.equal(FROM + 4 * HOUR)
    expect(d.closePrice).to.equal(98.98)
  })

  it('trailing take profit never closes at or below break even (spec 049 floor)', async () => {
    // TP 0.5 %, trailing 3 %: arms at 100.7 with a level ~97.7, under the
    // average; the drop to 97 must not close the deal, it disarms. It
    // re-arms at 101, best 108, level 104.76 → closes at 104.76.
    const r = await run({
      name: 'spec408-floor',
      symbols: [one],
      bars: ticks([100, 101, 97, 96, 101, 108, 104.5, 104]),
      settings: {
        useTp: true,
        tpPerc: '0.5',
        trailingTp: true,
        trailingTpPerc: '3',
        useSl: false,
        useDca: false,
      } as never,
    })
    const [d] = r.deals
    expect(d.status).to.equal('closed')
    expect(d.closedTime).to.equal(FROM + 6 * HOUR)
    expect(d.closePrice).to.equal(104.76)
    expect(d.profit.total).to.be.greaterThan(0)
  })
})

describe('spec 408 — combo trailing take profit follows net profit % (§6.3)', () => {
  // a wide base grid, so deals close by the take profit, not by the grid
  const comboSettings = {
    useTp: true,
    tpPerc: '0.5',
    useSl: false,
    useDca: true,
    baseStep: '20',
    baseGridLevels: '20',
    gridLevel: '5',
  } as Partial<DCABotSettings>

  it('arms where the plain combo take profit closes, trails past it, never closes at a loss', async () => {
    const bars = wave(one.pair, 300)
    const plain = await run({
      name: 'spec408-combo-plain',
      symbols: [one],
      bars,
      combo: true,
      settings: comboSettings as never,
    })
    const trailing = await run({
      name: 'spec408-combo-trailing',
      symbols: [one],
      bars,
      combo: true,
      settings: {
        ...comboSettings,
        trailingTp: true,
        trailingTpPerc: '0.2',
      } as never,
    })
    const plainClosed = plain.deals.filter((d) => d.status === 'closed')
    const trailClosed = trailing.deals.filter((d) => d.status === 'closed')
    expect(plainClosed.length).to.be.greaterThan(2)
    expect(trailClosed.length).to.be.greaterThan(2)
    // the plain take profit closes at the target
    for (const d of plainClosed) {
      expect(d.profit.perc).to.be.closeTo(0.5, 0.05)
    }
    // same first deal; the trail cannot close before profit first reached
    // the target, which is when the plain one closed
    expect(trailClosed[0].startTime).to.equal(plainClosed[0].startTime)
    expect(trailClosed[0].closedTime as number).to.be.at.least(
      plainClosed[0].closedTime as number,
    )
    // the trail let some deals run past the target
    expect(trailClosed.some((d) => d.profit.perc > 0.6)).to.equal(true)
    for (const d of trailClosed) {
      expect(
        d.profit.total,
        'never a loss (break-even floor)',
      ).to.be.greaterThan(0)
    }
  })
})

describe('spec 408 — trail off changes nothing', () => {
  it('trail: false on entry and DCA execution = the result without the fields', async () => {
    const bars = wave(one.pair, 300)
    const without = await run({
      name: 'spec408-off-a',
      symbols: [one],
      bars,
      settings: {},
    })
    const off = await run({
      name: 'spec408-off-b',
      symbols: [one],
      bars,
      settings: {
        entryExecution: { mode: 'chase', trail: false, trailPerc: 2 },
        dcaExecution: { mode: 'market', trail: false },
      } as never,
    })
    expect(without.deals.length).to.be.greaterThan(1)
    const strip = (r: typeof off) => {
      const f = fingerprint(r)
      return { ...f, sha256: undefined }
    }
    // the settings echo differs, everything computed must not
    expect(strip(off)).to.deep.equal(strip(without))
    expect(normalise(JSON.parse(JSON.stringify(off.deals)))).to.deep.equal(
      normalise(JSON.parse(JSON.stringify(without.deals))),
    )
  })
})
