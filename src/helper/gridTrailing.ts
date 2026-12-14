/**
 * Grid trailing up / trailing down (main-app spec 430).
 *
 * One pure planner shared by the live grid bot (main-app core) and both
 * backtests (server worker and browser), so a move is decided the same way
 * everywhere.
 *
 * - Trailing up moves a spot LONG grid up one step when price is one full step
 *   above the top: the lowest buy is cancelled and a buy is placed at the old
 *   top. Level count and budget stay the same.
 * - Trailing down adds one buy level one step below the grid when price falls
 *   below the lowest level, paid with extra quote, down to a floor.
 *
 * Every level keeps the quote amount it had when trailing started
 * (`levelQuote`), so a move changes exactly one order: re-sizing the grid
 * from the shifted range would re-size (and re-place) every order.
 */

export const GRID_TRAILING_COOLDOWN_MS = 60_000
export const GRID_TRAILING_HISTORY_MAX = 200

export type GridTrailingDir = 'up' | 'down'
export type GridTrailingStopReason = 'limit' | 'minOrder' | 'balance'

export type GridTrailingSettings = {
  topPrice: number | string
  lowPrice: number | string
  levels: number | string
  budget: number | string
  gridType: 'arithmetic' | 'geometric'
  orderFixedIn?: string
  futures?: boolean
  strategy?: string
  trailingUp?: boolean
  trailingUpLimit?: number | string | null
  trailingDown?: boolean
  trailingDownLimit?: number | string | null
}

/** The settings a move changes. */
export type GridTrailingRangeChange = {
  lowPrice?: number
  topPrice?: number
  levels?: number
  budget?: number
}

export type GridTrailingHistoryEntry = {
  at: number
  dir: GridTrailingDir
  low: number
  top: number
  levels: number
}

export type GridTrailingState = {
  originLow: number
  originTop: number
  originLevels: number
  originBudget: number
  /** Quote amount of one level when trailing started; pins order sizes. */
  levelQuote: number
  movesUp: number
  levelsAddedDown: number
  extraQuote: number
  lastMoveAt: number
  stopped: null | {
    dir: GridTrailingDir
    reason: GridTrailingStopReason
    at: number
  }
  history: GridTrailingHistoryEntry[]
}

export type GridTrailingPlan =
  | { kind: 'none' }
  | { kind: 'up'; newLow: number; newTop: number; placePrice: number }
  | {
      kind: 'down'
      newLow: number
      newLevels: number
      addedQuote: number
      placePrice: number
    }
  | { kind: 'stop'; dir: GridTrailingDir; reason: GridTrailingStopReason }

const num = (v: unknown) => {
  const n = parseFloat(`${v ?? ''}`)
  return isFinite(n) ? n : NaN
}

/** Why a bot cannot trail, or null when it can (spec 430 §4 rule 1). */
export function gridTrailingIneligible(
  s: Pick<GridTrailingSettings, 'futures' | 'strategy' | 'orderFixedIn'>,
): string | null {
  if (s.futures) return 'Trailing is available on spot grid bots only'
  if (s.strategy && s.strategy !== 'LONG')
    return 'Trailing is available on Long grid bots only'
  if (s.orderFixedIn && s.orderFixedIn !== 'quote')
    return 'Trailing needs the order size fixed in the quote currency'
  return null
}

export function gridTrailingOn(s: GridTrailingSettings): boolean {
  return !!(s.trailingUp || s.trailingDown) && !gridTrailingIneligible(s)
}

/** One grid step up from a price. */
export function gridStepUp(s: GridTrailingSettings, price: number): number {
  const low = num(s.lowPrice)
  const top = num(s.topPrice)
  const levels = num(s.levels)
  if (s.gridType === 'arithmetic') return price + (top - low) / levels
  return price * (top / low) ** (1 / levels)
}

/** One grid step down from a price. */
export function gridStepDown(s: GridTrailingSettings, price: number): number {
  const low = num(s.lowPrice)
  const top = num(s.topPrice)
  const levels = num(s.levels)
  if (s.gridType === 'arithmetic') return price - (top - low) / levels
  return price / (top / low) ** (1 / levels)
}

export function initGridTrailingState(
  s: GridTrailingSettings,
  levelQuote: number,
): GridTrailingState {
  return {
    originLow: num(s.lowPrice),
    originTop: num(s.topPrice),
    originLevels: num(s.levels),
    originBudget: num(s.budget),
    levelQuote,
    movesUp: 0,
    levelsAddedDown: 0,
    extraQuote: 0,
    lastMoveAt: 0,
    stopped: null,
    history: [],
  }
}

/** True when the stored origin no longer describes the range (user edit). */
export function gridTrailingOriginStale(
  s: GridTrailingSettings,
  st: GridTrailingState,
): boolean {
  const low = num(s.lowPrice)
  const top = num(s.topPrice)
  const levels = num(s.levels)
  if (!st.history.length) {
    return (
      low !== st.originLow || top !== st.originTop || levels !== st.originLevels
    )
  }
  const last = st.history[st.history.length - 1]
  const rel = (a: number, b: number) =>
    Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b), 1)
  return !(rel(low, last.low) && rel(top, last.top) && levels === last.levels)
}

/** The most extra quote trailing down can use (spec 430 §6.5 estimate). */
export function gridTrailingDownMaxExtra(
  s: GridTrailingSettings,
  levelQuote: number,
): { levels: number; quote: number } {
  const floor = num(s.trailingDownLimit)
  if (!s.trailingDown || !(floor > 0) || !(levelQuote > 0))
    return { levels: 0, quote: 0 }
  let p = num(s.lowPrice)
  let n = 0
  // Bounded: a floor far below with a tiny step must not spin forever.
  while (n < 10_000) {
    const next = gridStepDown(s, p)
    if (!(next > 0) || next < floor * (1 - 1e-9)) break
    p = next
    n++
  }
  return { levels: n, quote: n * levelQuote }
}

/**
 * Decide the next move for one price. Pure: no I/O, no mutation.
 * `now` is the price time (bar time in backtests).
 */
export function planGridTrailing({
  settings: s,
  state,
  price,
  now,
}: {
  settings: GridTrailingSettings
  state: GridTrailingState | null | undefined
  price: number
  now: number
}): GridTrailingPlan {
  if (!gridTrailingOn(s) || !(price > 0)) return { kind: 'none' }
  const lastMoveAt = state?.lastMoveAt ?? 0
  if (now - lastMoveAt < GRID_TRAILING_COOLDOWN_MS) return { kind: 'none' }
  const low = num(s.lowPrice)
  const top = num(s.topPrice)
  const levels = num(s.levels)
  if (!(low > 0) || !(top > low) || !(levels > 0)) return { kind: 'none' }

  if (s.trailingUp) {
    const nextTop = gridStepUp(s, top)
    if (price >= nextTop) {
      const limit = num(s.trailingUpLimit)
      if (limit > 0 && nextTop > limit * (1 + 1e-9)) {
        return state?.stopped?.dir === 'up' && state.stopped.reason === 'limit'
          ? { kind: 'none' }
          : { kind: 'stop', dir: 'up', reason: 'limit' }
      }
      return {
        kind: 'up',
        newLow: gridStepUp(s, low),
        newTop: nextTop,
        placePrice: top,
      }
    }
  }

  if (s.trailingDown && price < low) {
    const floor = num(s.trailingDownLimit)
    const newLow = gridStepDown(s, low)
    if (!(floor > 0) || !(newLow > 0) || newLow < floor * (1 - 1e-9)) {
      return state?.stopped?.dir === 'down' && state.stopped.reason === 'limit'
        ? { kind: 'none' }
        : { kind: 'stop', dir: 'down', reason: 'limit' }
    }
    // While paused for balance, try again at most every 15 minutes.
    if (
      state?.stopped?.dir === 'down' &&
      state.stopped.reason === 'balance' &&
      now - state.stopped.at < 15 * 60_000
    ) {
      return { kind: 'none' }
    }
    return {
      kind: 'down',
      newLow,
      newLevels: levels + 1,
      addedQuote: state?.levelQuote ?? 0,
      placePrice: newLow,
    }
  }
  return { kind: 'none' }
}

/**
 * The settings and state after a move or stop. Pure. For a geometric grid
 * that grows down, top/low ratio changes with the extra level, so the step is
 * kept by deriving the new low from the old step (see gridStepDown) and the
 * level count grows by one: (top/newLow)^(1/(n+1)) equals the old ratio.
 */
export function applyGridTrailingPlan(
  s: GridTrailingSettings,
  state: GridTrailingState,
  plan: GridTrailingPlan,
  now: number,
): {
  settings: GridTrailingRangeChange
  state: GridTrailingState
} {
  const next: GridTrailingState = {
    ...state,
    history: [...state.history],
  }
  const push = (e: GridTrailingHistoryEntry) => {
    next.history.push(e)
    if (next.history.length > GRID_TRAILING_HISTORY_MAX)
      next.history.splice(0, next.history.length - GRID_TRAILING_HISTORY_MAX)
  }
  if (plan.kind === 'up') {
    next.movesUp += 1
    next.lastMoveAt = now
    next.stopped = null
    const levels = num(s.levels)
    push({ at: now, dir: 'up', low: plan.newLow, top: plan.newTop, levels })
    return {
      settings: { lowPrice: plan.newLow, topPrice: plan.newTop },
      state: next,
    }
  }
  if (plan.kind === 'down') {
    next.levelsAddedDown += 1
    next.extraQuote += plan.addedQuote
    next.lastMoveAt = now
    next.stopped = null
    const top = num(s.topPrice)
    push({
      at: now,
      dir: 'down',
      low: plan.newLow,
      top,
      levels: plan.newLevels,
    })
    return {
      settings: {
        lowPrice: plan.newLow,
        levels: plan.newLevels,
        budget: num(s.budget) + plan.addedQuote,
      },
      state: next,
    }
  }
  if (plan.kind === 'stop') {
    next.stopped = { dir: plan.dir, reason: plan.reason, at: now }
    return { settings: {}, state: next }
  }
  return { settings: {}, state: next }
}
