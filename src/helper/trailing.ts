/**
 * Spec 408 (main-app `core/specs/408.trailing-execution.md`) — the trailing
 * rule, pure. The bot engine has the same function in main-app
 * `core/src/bot/dca/trailing.ts`; both reproduce
 * `specs/408.trailing-fixtures.json` (spec §8.3), so a change here needs the
 * same change there.
 *
 * Buy side (long base order / DCA orders, short take profit): best = lowest
 * price since start, trigger = best × (1 + d/100), fires when price ≥ trigger.
 * Sell side (long take profit, short base order / DCA orders): best = highest,
 * trigger = best × (1 − d/100), fires when price ≤ trigger.
 */
import type { OrderExecution, TrailOnExpire } from '../types'

export type TrailSide = 'buy' | 'sell'

export type TrailState = {
  startedAt: number
  startPrice: number
  best: number
  trigger: number
  /** ms; 0 = no limit */
  expiresAt: number
}

export type TrailStep = {
  state: TrailState
  /** price turned back to the trigger on this update */
  fired: boolean
  /** the time ran out on this update (tested before the price) */
  expired: boolean
}

/** Trailing distance when the setting is absent or out of range. */
export const DEFAULT_TRAIL_PERC = 1
export const MIN_TRAIL_PERC = 0.1
export const MAX_TRAIL_PERC = 10
export const MAX_TRAIL_EXPIRE_MIN = 10_080

/** Trailing on for a stage's execution (absent / false = off). */
export const isTrailOn = (e: OrderExecution | null | undefined): boolean =>
  !!e && typeof e === 'object' && e.trail === true

/** `trailPerc`, or the default when absent or out of range. */
export const trailPercOf = (
  e: Pick<OrderExecution, 'trailPerc'> | null | undefined,
): number => {
  const n = Number(e?.trailPerc)
  return Number.isFinite(n) && n >= MIN_TRAIL_PERC && n <= MAX_TRAIL_PERC
    ? n
    : DEFAULT_TRAIL_PERC
}

/** Milliseconds before a trailing base order gives up; 0 = never. */
export const trailExpireMsOf = (
  e: Pick<OrderExecution, 'trailExpireMin'> | null | undefined,
): number => {
  const n = Number(e?.trailExpireMin)
  return Number.isFinite(n) && n > 0
    ? Math.min(n, MAX_TRAIL_EXPIRE_MIN) * 60_000
    : 0
}

export const trailOnExpireOf = (
  e: Pick<OrderExecution, 'trailOnExpire'> | null | undefined,
): TrailOnExpire => (e?.trailOnExpire === 'market' ? 'market' : 'cancel')

/** The trigger price for a best price. */
export const trailTrigger = (side: TrailSide, best: number, d: number) =>
  side === 'buy' ? best * (1 + d / 100) : best * (1 - d / 100)

/** Start a trail at `price` (the start point's price). */
export const startTrail = (p: {
  side: TrailSide
  d: number
  price: number
  now: number
  /** 0 = no limit */
  expireMs?: number
}): TrailState => ({
  startedAt: p.now,
  startPrice: p.price,
  best: p.price,
  trigger: trailTrigger(p.side, p.price, p.d),
  expiresAt: (p.expireMs ?? 0) > 0 ? p.now + (p.expireMs ?? 0) : 0,
})

/**
 * One price update. Expiry is tested first; then the best price moves, then
 * the trigger (only toward the price, never back), then the fire condition —
 * so a single update can never both set a new extreme and fire.
 */
export const stepTrail = (
  state: TrailState,
  p: { side: TrailSide; d: number; price: number; now: number },
): TrailStep => {
  if (state.expiresAt > 0 && p.now >= state.expiresAt) {
    return { state, fired: false, expired: true }
  }
  if (!Number.isFinite(p.price) || p.price <= 0) {
    return { state, fired: false, expired: false }
  }
  const buy = p.side === 'buy'
  const newExtreme = buy ? p.price < state.best : p.price > state.best
  const best = newExtreme ? p.price : state.best
  const candidate = trailTrigger(p.side, best, p.d)
  const trigger = buy
    ? Math.min(state.trigger, candidate)
    : Math.max(state.trigger, candidate)
  const next = { ...state, best, trigger }
  const fired = !newExtreme && (buy ? p.price >= trigger : p.price <= trigger)
  return { state: next, fired, expired: false }
}

/**
 * Spec 408 §6.3 — a combo take profit trails the deal's NET PROFIT % (not a
 * price). `peak` = highest net profit % since arming, `fireAt` = peak − d
 * (percentage points).
 */
export type ProfitTrail = { peak: number; fireAt: number }

export type ProfitTrailStep = {
  /** null = not armed */
  state: ProfitTrail | null
  fired: boolean
  /** armed, and profit fell to break even (0) or below first */
  disarmed: boolean
}

/**
 * One net-profit update of a combo trailing take profit (values in %).
 * Not armed: arms when value ≥ tpPerc (peak = value). Armed: a new peak
 * moves the fire level up (never down); value ≤ fireAt fires when fireAt is
 * above 0; otherwise value ≤ 0 disarms (the break-even floor) and the take
 * profit waits to be reached again. A fire level at or below 0 can never
 * fire — that close would be a loss — so profit reaching 0 disarms first.
 */
export const stepProfitTrail = (
  state: ProfitTrail | null,
  p: { value: number; tpPerc: number; d: number },
): ProfitTrailStep => {
  const { value, tpPerc, d } = p
  if (!Number.isFinite(value)) {
    return { state, fired: false, disarmed: false }
  }
  if (!state) {
    return value >= tpPerc
      ? {
          state: { peak: value, fireAt: value - d },
          fired: false,
          disarmed: false,
        }
      : { state: null, fired: false, disarmed: false }
  }
  if (value > state.peak) {
    return {
      state: { peak: value, fireAt: value - d },
      fired: false,
      disarmed: false,
    }
  }
  if (state.fireAt > 0 && value <= state.fireAt) {
    return { state, fired: true, disarmed: false }
  }
  if (value <= 0) {
    return { state: null, fired: false, disarmed: true }
  }
  return { state, fired: false, disarmed: false }
}

/** Has `price` reached a level on this side (buy: at or below it). */
export const levelReached = (side: TrailSide, level: number, price: number) =>
  side === 'buy' ? price <= level : price >= level

/** Base order and DCA orders: buy side for a long bot. */
export const entryTrailSide = (isLong: boolean): TrailSide =>
  isLong ? 'buy' : 'sell'

/** Take profit / stop loss: sell side for a long bot. */
export const exitTrailSide = (isLong: boolean): TrailSide =>
  isLong ? 'sell' : 'buy'

/**
 * A candle's price path, the order the backtester walks a bar in everywhere
 * (trailing take profit included): a bull candle goes open → low → high →
 * close, a bear candle open → high → low → close. Between two points price
 * moves one way, so a trail stepped on these four points fires where the
 * continuous path would (the fill is the trigger price, not the point).
 */
export const candlePath = (b: {
  open: number
  high: number
  low: number
  close: number
}): number[] =>
  b.close >= b.open
    ? [b.open, b.low, b.high, b.close]
    : [b.open, b.high, b.low, b.close]
