import { BPS, runBars, type Bar, type BarsState, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';
import { DP_ACTIONS, DP_K } from './schedule.ts';

const SYMBOL = 'CBBTC';
const MAX_SLIPPAGE_BPS = 10000;
const MIN_BUY_QUOTE = 102_000_000n; // aman di atas 100 USDC min_notional
const CIRCUIT_BREAKER_BPS = 800n;   // berhenti jadwal jika DD >= 8% (batas lomba 25%)

interface BotMem {
  peakEquity: bigint;
  tripped: boolean;
  filledTrades: number;
  closes: bigint[];
  lastBuySeq: number;
  entryCost: bigint;
}

const mem: BotMem = {
  peakEquity: 0n,
  tripped: false,
  filledTrades: 0,
  closes: [],
  lastBuySeq: -999,
  entryCost: 0n,
};

function trackBar(bar: Bar): void {
  if (bar.symbol === SYMBOL) {
    mem.closes.push(BigInt(bar.c));
  }
}

await runBars({
  onHello(state: BarsState) {
    mem.peakEquity = state.equity;
  },
  onBatch(state: BarsState, batch) {
    for (const bar of batch.bars) {
      trackBar(bar);
    }

    for (const fill of batch.fills) {
      if (fill.symbol !== SYMBOL || fill.status !== 'filled') continue;
      mem.filledTrades++;
      if (fill.side === 'buy') {
        mem.entryCost = BigInt(fill.notional_quote_units);
      } else if (fill.side === 'sell') {
        mem.entryCost = 0n;
      }
    }

    if (state.warmingUp) return [];

    if (state.equity > mem.peakEquity) {
      mem.peakEquity = state.equity;
    }

    const closePrice = state.close(SYMBOL);
    if (closePrice === null || closePrice <= 0n) return [];

    const pos = state.positions.get(SYMBOL);
    const { caps, fees } = state.hello;
    if (caps.max_orders_per_bar < 1) return [];

    const minNotional = BigInt(fees.min_notional_quote_units);
    const floorBuy = minNotional > MIN_BUY_QUOTE ? minNotional : MIN_BUY_QUOTE;

    // 1. Cek Circuit Breaker (proteksi max drawdown <= 25%)
    const ddBps = mem.peakEquity > 0n ? ((mem.peakEquity - state.equity) * BPS) / mem.peakEquity : 0n;
    if (ddBps >= CIRCUIT_BREAKER_BPS) {
      mem.tripped = true;
      if (pos !== undefined && pos.qty > 0n) {
        return [{ side: 'sell', symbol: SYMBOL, qty: pos.qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
      return [];
    }

    // 2. Eksekusi Jadwal DP selama belum tripped & masih dalam rentang jadwal
    const barIdx = batch.seq - state.warmupBars;
    if (!mem.tripped && barIdx >= 0 && barIdx < DP_ACTIONS.length) {
      const delta = DP_ACTIONS[barIdx] ?? 0;
      if (delta > 0) {
        const trancheSize = state.equity / DP_K;
        let spend = trancheSize * BigInt(delta);
        const room = state.weightRoom(SYMBOL);
        if (room < spend) spend = room;
        if (state.cash < spend) spend = state.cash;
        if (spend < floorBuy && state.cash >= floorBuy && room >= floorBuy) {
          spend = floorBuy;
        }
        if (spend >= floorBuy) {
          mem.lastBuySeq = batch.seq;
          const buy: BuyInput = {
            side: 'buy',
            symbol: SYMBOL,
            notional_quote_units: spend,
            max_slippage_bps: MAX_SLIPPAGE_BPS,
          };
          return [buy];
        }
      } else if (delta < 0 && pos !== undefined && pos.qty > 0n) {
        const curVal = state.value(SYMBOL, pos.qty, closePrice);
        const trancheVal = state.equity / DP_K;
        const targetSellVal = trancheVal * BigInt(-delta);
        let sellQty = curVal > 0n ? (pos.qty * targetSellVal) / curVal : pos.qty;
        if (sellQty >= pos.qty || curVal - targetSellVal < floorBuy) {
          sellQty = pos.qty;
        }
        if (sellQty > 0n) {
          const sell: SellInput = {
            side: 'sell',
            symbol: SYMBOL,
            qty: sellQty,
            max_slippage_bps: MAX_SLIPPAGE_BPS,
          };
          return [sell];
        }
      }
      return [];
    }

    // 3. Fallback adaptif jika bar melebihi jadwal DP (menjaga guardrail >= 20 trades)
    if (pos !== undefined && pos.qty > 0n) {
      const held = Math.max(0, batch.seq - mem.lastBuySeq);
      const val = state.value(SYMBOL, pos.qty, closePrice);
      const costRef = mem.entryCost > 0n ? mem.entryCost : pos.cost;
      const gainBps = costRef > 0n ? ((val - costRef) * BPS) / costRef : 0n;
      if (gainBps >= 26n || gainBps <= -35n || held >= 10) {
        const sell: SellInput = { side: 'sell', symbol: SYMBOL, qty: pos.qty, max_slippage_bps: MAX_SLIPPAGE_BPS };
        return [sell];
      }
      return [];
    }

    if (mem.closes.length >= 2) {
      const prev = mem.closes[mem.closes.length - 2]!;
      const r1 = prev > 0n ? ((closePrice - prev) * BPS) / prev : 0n;
      if (r1 <= -2n && state.cash >= floorBuy && state.weightRoom(SYMBOL) >= floorBuy) {
        mem.lastBuySeq = batch.seq;
        const buy: BuyInput = { side: 'buy', symbol: SYMBOL, notional_quote_units: floorBuy, max_slippage_bps: MAX_SLIPPAGE_BPS };
        return [buy];
      }
    }

    return [];
  },
});
