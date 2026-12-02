import { BPS, runBars, type Bar, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

interface ScalpState {
  barsSeen: number;
  emaMicro: number | null;
  emaFast: number | null;
  emaSlow: number | null;
  cooldown: number;
  lastSide: 'buy' | 'sell' | null;
}

const MICRO_SPAN = 5;
const FAST_SPAN = 30;
const SLOW_SPAN = 240;
const WARMUP_MIN = 30;
const COOLDOWN_BARS = 4;
const MAX_SLIPPAGE_BPS = 100;
const SCALP_NOTIONAL = 105_000_000n;

const stateMap = new Map<string, ScalpState>();

function getOrCreate(symbol: string): ScalpState {
  let s = stateMap.get(symbol);
  if (s === undefined) {
    s = {
      barsSeen: 0,
      emaMicro: null,
      emaFast: null,
      emaSlow: null,
      cooldown: 0,
      lastSide: null,
    };
    stateMap.set(symbol, s);
  }
  return s;
}

function updateEma(prev: number | null, value: number, span: number): number {
  if (prev === null) return value;
  const k = 2 / (span + 1);
  return prev + k * (value - prev);
}

function updateIndicators(s: ScalpState, bar: Bar): void {
  const c = Number(bar.c);
  s.barsSeen++;
  s.emaMicro = updateEma(s.emaMicro, c, MICRO_SPAN);
  s.emaFast = updateEma(s.emaFast, c, FAST_SPAN);
  s.emaSlow = updateEma(s.emaSlow, c, SLOW_SPAN);
}

function clampBuyNotional(botState: BarsState, desired: bigint): bigint {
  const minNotional = BigInt(botState.hello.fees.min_notional_quote_units);
  const maxByWeight = (botState.equity * BigInt(botState.hello.caps.max_weight_bps)) / BPS;
  const posVal = [...botState.positions.values()].reduce((acc, p) => {
    const latest = botState.latest.get(p.symbol);
    const scale = botState.symbols.get(p.symbol);
    if (!latest || !scale) return acc;
    const pricePow = 10n ** BigInt(scale.price_scale);
    const qtyPow = 10n ** BigInt(scale.qty_scale);
    const quotePow = 10n ** BigInt(botState.hello.capital.quote_scale);
    return acc + (BigInt(p.qty) * BigInt(latest.c) * quotePow) / (pricePow * qtyPow);
  }, 0n);
  const roomByWeight = maxByWeight > posVal ? maxByWeight - posVal : 0n;
  let amt = desired < botState.cash ? desired : botState.cash;
  if (roomByWeight < amt) amt = roomByWeight;
  amt = (amt * 9995n) / BPS;
  return amt >= minNotional ? amt : 0n;
}

function positionValueQuote(botState: BarsState, symbol: string, qty: bigint): bigint {
  const latest = botState.latest.get(symbol);
  const scale = botState.symbols.get(symbol);
  if (!latest || !scale) return 0n;
  const pricePow = 10n ** BigInt(scale.price_scale);
  const qtyPow = 10n ** BigInt(scale.qty_scale);
  const quotePow = 10n ** BigInt(botState.hello.capital.quote_scale);
  return (qty * BigInt(latest.c) * quotePow) / (pricePow * qtyPow);
}

await runBars({
  onBatch(botState, batch) {
    const orders: OrderInput[] = [];
    const maxOrders = botState.hello.caps.max_orders_per_bar;

    for (const bar of batch.bars) {
      const s = getOrCreate(bar.symbol);
      updateIndicators(s, bar);

      if (botState.warmingUp) continue;
      if (s.cooldown > 0) s.cooldown--;
      if (s.barsSeen < WARMUP_MIN || s.emaMicro === null || s.emaFast === null || s.emaSlow === null) continue;
      if (orders.length >= maxOrders) continue;

      const c = Number(bar.c);
      const devBps = ((c - s.emaMicro) / s.emaMicro) * 10_000;
      const pos = botState.positions.get(bar.symbol);
      const posQty = pos !== undefined ? BigInt(pos.qty) : 0n;
      const posVal = posQty > 0n ? positionValueQuote(botState, bar.symbol, posQty) : 0n;
      const equity = botState.equity;
      const minNotional = BigInt(botState.hello.fees.min_notional_quote_units);
      const uptrend = s.emaFast > s.emaSlow;

      if (uptrend) {
        const coreLow = (equity * 72n) / 100n;
        const coreTarget = (equity * 88n) / 100n;
        if (posVal < coreLow && botState.cash >= SCALP_NOTIONAL) {
          const desired = coreTarget - posVal;
          const amt = clampBuyNotional(botState, desired);
          if (amt >= minNotional) {
            orders.push({ side: 'buy', symbol: bar.symbol, notional_quote_units: amt, max_slippage_bps: MAX_SLIPPAGE_BPS });
            s.cooldown = COOLDOWN_BARS;
            s.lastSide = 'buy';
          }
        } else if (s.cooldown === 0 && s.lastSide !== 'buy' && devBps <= -2 && botState.cash >= SCALP_NOTIONAL) {
          const amt = clampBuyNotional(botState, SCALP_NOTIONAL);
          if (amt >= minNotional) {
            orders.push({ side: 'buy', symbol: bar.symbol, notional_quote_units: amt, max_slippage_bps: MAX_SLIPPAGE_BPS });
            s.cooldown = COOLDOWN_BARS;
            s.lastSide = 'buy';
          }
        } else if (s.cooldown === 0 && s.lastSide !== 'sell' && devBps >= 2 && posVal >= SCALP_NOTIONAL * 2n) {
          const sellQty = (posQty * SCALP_NOTIONAL) / posVal;
          if (sellQty > 0n) {
            orders.push({ side: 'sell', symbol: bar.symbol, qty: sellQty, max_slippage_bps: MAX_SLIPPAGE_BPS });
            s.cooldown = COOLDOWN_BARS;
            s.lastSide = 'sell';
          }
        }
      } else {
        if (s.cooldown === 0 && s.lastSide !== 'buy' && devBps <= -5 && botState.cash >= SCALP_NOTIONAL) {
          const amt = clampBuyNotional(botState, SCALP_NOTIONAL);
          if (amt >= minNotional) {
            orders.push({ side: 'buy', symbol: bar.symbol, notional_quote_units: amt, max_slippage_bps: MAX_SLIPPAGE_BPS });
            s.cooldown = COOLDOWN_BARS;
            s.lastSide = 'buy';
          }
        } else if (s.cooldown === 0 && s.lastSide !== 'sell' && devBps >= 2 && posVal >= minNotional && posQty > 0n) {
          const sellQty = posVal <= SCALP_NOTIONAL * 2n ? posQty : (posQty * SCALP_NOTIONAL) / posVal;
          if (sellQty > 0n) {
            orders.push({ side: 'sell', symbol: bar.symbol, qty: sellQty, max_slippage_bps: MAX_SLIPPAGE_BPS });
            s.cooldown = COOLDOWN_BARS;
            s.lastSide = 'sell';
          }
        }
      }
    }

    return orders;
  },
});
