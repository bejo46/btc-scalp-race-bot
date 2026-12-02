import { BPS, runBars, type Bar, type BarsState, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const MAX_SLIPPAGE_BPS = 50;
const TARGET_GAIN_BPS = 24n;
const STOP_LOSS_BPS = 32n;
const MAX_HOLD_BARS = 10;
const COOLDOWN_BARS = 1;

interface State {
  closes: bigint[];
  entryBar: number;
  entryCost: bigint;
  lastExitBar: number;
}

const st: State = {
  closes: [],
  entryBar: -999,
  entryCost: 0n,
  lastExitBar: -999,
};

function pushBar(bar: Bar): void {
  if (bar.symbol === SYMBOL) {
    st.closes.push(BigInt(bar.c));
  }
}

await runBars({
  onBatch(state: BarsState, batch) {
    for (const bar of batch.bars) {
      pushBar(bar);
    }

    for (const fill of batch.fills) {
      if (fill.symbol !== SYMBOL || fill.status !== 'filled') continue;
      if (fill.side === 'buy') {
        st.entryBar = fill.fill_bar;
        st.entryCost = BigInt(fill.notional_quote_units);
      } else if (fill.side === 'sell') {
        st.lastExitBar = fill.fill_bar;
        st.entryCost = 0n;
      }
    }

    if (state.warmingUp) return [];

    const closePrice = state.close(SYMBOL);
    if (closePrice === null || closePrice <= 0n) return [];

    const pos = state.positions.get(SYMBOL);
    const { caps, fees } = state.hello;
    const minNotional = BigInt(fees.min_notional_quote_units);
    const floorBuy = minNotional > 100_000_000n ? minNotional : 100_000_000n;

    if (pos !== undefined && pos.qty > 0n) {
      const heldBars = Math.max(0, batch.seq - st.entryBar);
      const markVal = state.value(SYMBOL, pos.qty, closePrice);
      const costRef = st.entryCost > 0n ? st.entryCost : pos.cost;
      const gainBps = costRef > 0n ? ((markVal - costRef) * BPS) / costRef : 0n;

      if (gainBps >= TARGET_GAIN_BPS || gainBps <= -STOP_LOSS_BPS || heldBars >= MAX_HOLD_BARS) {
        const sellOrder: SellInput = {
          side: 'sell',
          symbol: SYMBOL,
          qty: pos.qty,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        };
        return [sellOrder];
      }
      return [];
    }

    if (batch.seq - st.lastExitBar < COOLDOWN_BARS) return [];
    if (st.closes.length < 4 || caps.max_orders_per_bar < 1) return [];

    const c1 = st.closes[st.closes.length - 2]!;
    const c2 = st.closes[st.closes.length - 3]!;
    const c3 = st.closes[st.closes.length - 4]!;
    if (c1 <= 0n || c2 <= 0n || c3 <= 0n) return [];

    const r1 = ((closePrice - c1) * BPS) / c1;
    const r2 = ((closePrice - c2) * BPS) / c2;
    const r3 = ((closePrice - c3) * BPS) / c3;
    if (r1 > -1n && r2 > -1n && r3 > -2n) return [];

    const weightRoom = state.weightRoom(SYMBOL);
    let spend = (state.cash * 45n) / 100n;
    if (weightRoom < spend) spend = weightRoom;
    if (state.cash < spend) spend = state.cash;

    if (spend < floorBuy) {
      if (state.cash >= floorBuy && weightRoom >= floorBuy) {
        spend = floorBuy;
      } else {
        return [];
      }
    }

    const estImpact = state.impactBps(SYMBOL, spend) ?? 0n;
    const estCost = BigInt(fees.fee_bps) + BigInt(fees.slippage_bps) + estImpact;
    if (estCost > BigInt(MAX_SLIPPAGE_BPS)) return [];

    const buyOrder: BuyInput = {
      side: 'buy',
      symbol: SYMBOL,
      notional_quote_units: spend,
      max_slippage_bps: MAX_SLIPPAGE_BPS,
    };
    return [buyOrder];
  },
});
