import {
  CloseConditionEnum,
  DCAConditionEnum,
  IndicatorAction,
  IndicatorEnum,
  IndicatorSection,
  ScaleDcaTypeEnum,
} from '../types'
import type {
  DCABotSettings,
  ExchangeEnum,
  ExchangeIntervals,
  FullBar,
  SettingsIndicators,
} from '../types'

/**
 * Spec 419 — one series of another pair's (or exchange's) candles that a
 * sourced indicator computes on. `key` is what the engine files the series
 * under (`indicatorSourceKey`); `countBack` is the warm-up the indicators of
 * that series need, in candles of `interval` before the period start.
 */
export type IndicatorSourceSeries = {
  key: string
  symbol: string
  exchange: ExchangeEnum
  interval: ExchangeIntervals
  countBack: number
}

/**
 * Candles of a source series handed to `test(bars, …, sourceBars)`: one entry
 * per (key, interval). The bars' own `symbol` is ignored; they are filed under
 * `key`.
 */
export type IndicatorSourceBars = {
  key: string
  interval: ExchangeIntervals
  bar: FullBar[]
}

/** Indicator types with no candle series of their own (deal, clock, none). */
const typesWithoutCandles = new Set<IndicatorEnum>([
  IndicatorEnum.unpnl,
  IndicatorEnum.session,
  IndicatorEnum.bullBear,
  IndicatorEnum.ic,
])

type SourceSettings = Pick<
  DCABotSettings,
  | 'dcaCondition'
  | 'scaleDcaType'
  | 'useDca'
  | 'dealCloseCondition'
  | 'useTp'
  | 'dealCloseConditionSL'
  | 'useSl'
>

/**
 * Spec 419 §4 — whether an indicator may read another pair's or exchange's
 * candles. Refused wherever the indicator's value is used as a price or a
 * distance on the traded pair, and for types with no candles:
 *
 * - `indicatorAction = riskReward`;
 * - `startDca` while the DCA orders are scaled by ATR/ADR (`scaleAr`);
 * - `closeDeal` (take profit) while the TP is dynamic (`tpAr`);
 * - `closeDeal` with section `sl` while the stop is dynamic (`slAr`);
 * - types `unpnl`, `session`, `bullBear`, `ic`.
 *
 * It says nothing about whether a source is set; the engine ignores a source
 * on a refused use.
 */
export const indicatorSourceAllowed = (
  indicator: Pick<SettingsIndicators, 'type' | 'indicatorAction' | 'section'>,
  settings: Partial<SourceSettings>,
): boolean => {
  if (typesWithoutCandles.has(indicator.type)) {
    return false
  }
  const action = indicator.indicatorAction
  if (action === IndicatorAction.riskReward) {
    return false
  }
  if (action === IndicatorAction.startDca) {
    const scaleAr =
      (settings.dcaCondition === DCAConditionEnum.percentage ||
        !settings.dcaCondition) &&
      [ScaleDcaTypeEnum.adr, ScaleDcaTypeEnum.atr].includes(
        settings.scaleDcaType ?? ScaleDcaTypeEnum.percentage,
      ) &&
      !!settings.useDca
    return !scaleAr
  }
  if (action === IndicatorAction.closeDeal) {
    if (indicator.section === IndicatorSection.sl) {
      return !(
        settings.dealCloseConditionSL === CloseConditionEnum.dynamicAr &&
        !!settings.useSl
      )
    }
    return !(
      settings.dealCloseCondition === CloseConditionEnum.dynamicAr &&
      !!settings.useTp
    )
  }
  return true
}

/**
 * The key a sourced indicator's series is filed under:
 * `src:<sourceSymbol>@<sourceExchange ?? botExchange>`. `undefined` when the
 * indicator reads the traded pair: no `sourceSymbol`, or a source equal to
 * the traded pair on the bot's exchange (spec 419 §2 rule 2). It does not
 * check `indicatorSourceAllowed`.
 */
export const indicatorSourceKey = (
  indicator: Pick<SettingsIndicators, 'sourceSymbol' | 'sourceExchange'>,
  tradedPair: string,
  botExchange: ExchangeEnum,
): string | undefined => {
  const symbol = indicator.sourceSymbol
  if (!symbol) {
    return undefined
  }
  const exchange = indicator.sourceExchange ?? botExchange
  if (symbol === tradedPair && exchange === botExchange) {
    return undefined
  }
  return `src:${symbol}@${exchange}`
}
