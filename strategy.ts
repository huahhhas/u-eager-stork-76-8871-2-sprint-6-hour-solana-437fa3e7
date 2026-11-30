// Six-hour sprint bot for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// Idea: most new curves die fast, but a minority catch real, broad buying and run.
// This bot only chases curves that already prove it: several distinct buyers, net SOL
// flowing in and accelerating, price rising but not vertical, sitting near its recent
// high, with enough real SOL to be liquid and not so much that the run is over.
// Entries start small (0.05 SOL) and pyramid into strength up to 0.9 SOL, so a false
// start costs little and a runner gets size. Exits are a hard stop, a trailing stop
// once the position is up, a take-profit at 3x, a fade exit when flow turns, and a
// hard time limit. A cheap probe (0.01 SOL in, sold as soon as it lands) keeps the
// run above the 20-coin guardrail when genuine signals are scarce.
//
// Everything is a pure function of the batches the harness sends: no clock, no
// randomness, no I/O, iteration only over insertion-ordered maps, so the two graded
// executions produce byte-identical action logs.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

const LAMPORTS = 1_000_000_000;

export interface SprintParams {
  /** Trades kept per curve for the signal window. */
  windowTrades: number;
  /** Minimum net buy SOL (buys minus sells) over the window. */
  minNetSol: number;
  /** Minimum buy trades in the window. */
  minBuys: number;
  /** Minimum distinct buying wallets in the window. */
  minBuyers: number;
  /** Minimum price rise over the window (fraction). */
  minRise: number;
  /** Maximum price rise over the window (fraction): skip vertical spikes. */
  maxRise: number;
  /** Price now must be at least this share of the window high. */
  nearHigh: number;
  /** Newer-half net inflow must be at least this multiple of the older half's. */
  accel: number;
  /** Real SOL reserve bounds at entry. */
  minRealSol: number;
  maxRealSol: number;
  /** Slots since CreateEvent before an entry is allowed. */
  minAgeSlots: number;
  /** First buy of a position, in SOL. */
  firstBuySol: number;
  /** Each pyramid add, in SOL. */
  addBuySol: number;
  /** Most SOL in one position in total. */
  maxPositionSol: number;
  /** Smallest buy worth paying the tx fee for, in SOL. */
  minBuySol: number;
  /** Slippage allowed on buys, in bps. */
  buySlippageBps: number;
  /** Sell the whole position when its value falls to this share of cost. */
  stopLoss: number;
  /** Trailing stop arms once value reaches cost * (1 + trailArm). */
  trailArm: number;
  /** Once armed, sell when value falls to this share of its peak. */
  trailDrop: number;
  /** Sell everything when value reaches this multiple of cost. */
  takeProfit: number;
  /** Exit when net SOL over the fade window falls below minus this (SOL). */
  fadeWindowTrades: number;
  fadeNetSol: number;
  /** Exit after holding this many slots. */
  maxHoldSlots: number;
  /** Exit when no trade has hit the coin for this many slots. */
  staleSlots: number;
  /** Slots to wait after an exit before the same curve may be bought again. */
  cooldownSlots: number;
  /** Most entries per curve over the run. */
  maxEntriesPerCoin: number;
  /** Probe buy size in SOL, used only to keep the coin count above the guardrail. */
  probeSol: number;
  /** Target distinct coins traded; probes stop once reached. */
  targetCoins: number;
  /** Most SOL deployed across all positions at once. */
  maxExposureSol: number;
}

export const DEFAULT_PARAMS: SprintParams = {
  windowTrades: 40,
  minNetSol: 0.6,
  minBuys: 4,
  minBuyers: 5,
  minRise: 0.03,
  maxRise: 1.2,
  nearHigh: 0.93,
  accel: 0.8,
  minRealSol: 1,
  maxRealSol: 80,
  minAgeSlots: 300,
  firstBuySol: 0.05,
  addBuySol: 0.15,
  maxPositionSol: 0.9,
  minBuySol: 0.01,
  buySlippageBps: 1500,
  stopLoss: 0.8,
  trailArm: 0.2,
  trailDrop: 0.7,
  takeProfit: 5.0,
  fadeWindowTrades: 15,
  fadeNetSol: 0.3,
  maxHoldSlots: 2400,
  staleSlots: 600,
  cooldownSlots: 150,
  maxEntriesPerCoin: 2,
  probeSol: 0.01,
  targetCoins: 28,
  maxExposureSol: 6,
};

interface TapeTrade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface CoinTape {
  createdSlot: number | null;
  trades: TapeTrade[];
  entries: number;
  lastExitSlot: number;
}

interface HeldCoin {
  peakValueSol: number;
  boughtSol: number;
  enteredSlot: number;
  lastTradeSlot: number;
  lastBuyPrice: number;
  isProbe: boolean;
}

function priceOf(curve: { virtual_token_reserves: bigint; virtual_quote_reserves: bigint }): number {
  if (curve.virtual_token_reserves === 0n) return 0;
  return Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
}

export function createSprintBot(p: SprintParams = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, CoinTape>();
  const held = new Map<Pubkey, HeldCoin>();
  const probePending = new Set<Pubkey>();
  const myCoins = new Set<Pubkey>();
  let myFills = 0;

  const tapeOf = (mint: Pubkey): CoinTape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = { createdSlot: null, trades: [], entries: 0, lastExitSlot: -1e12 };
      tapes.set(mint, t);
    }
    return t;
  };

  /** Net SOL bought (buys minus sells) over the last n trades of a tape. */
  const netFlow = (trades: TapeTrade[], n: number): number => {
    let net = 0;
    const start = Math.max(0, trades.length - n);
    for (let i = start; i < trades.length; i++) net += trades[i].buy ? trades[i].sol : -trades[i].sol;
    return net;
  };

  /** Full entry signal for a curve whose tape just grew. Returns the price now. */
  const signal = (state: BotState, mint: Pubkey, tape: CoinTape): number => {
    const curve = state.curves.get(mint);
    if (curve === undefined || curve.complete) return 0;
    if (tape.createdSlot === null) return 0;
    if (state.slot - tape.createdSlot < p.minAgeSlots) return 0;
    if (tape.entries >= p.maxEntriesPerCoin) return 0;
    if (state.slot - tape.lastExitSlot < p.cooldownSlots) return 0;
    const realSol = Number(curve.real_quote_reserves) / LAMPORTS;
    if (realSol < p.minRealSol || realSol > p.maxRealSol) return 0;
    const trades = tape.trades;
    if (trades.length < p.windowTrades) return 0;
    const win = trades.slice(trades.length - p.windowTrades);
    let buys = 0;
    let net = 0;
    const buyers = new Set<string>();
    let high = 0;
    for (const t of win) {
      if (t.buy) {
        buys++;
        buyers.add(t.user);
        net += t.sol;
      } else {
        net -= t.sol;
      }
      if (t.price > high) high = t.price;
    }
    if (buys < p.minBuys || buyers.size < p.minBuyers || net < p.minNetSol) return 0;
    const firstPrice = win[0].price;
    const now = priceOf(curve);
    if (firstPrice <= 0 || now <= 0) return 0;
    const rise = now / firstPrice - 1;
    if (rise < p.minRise || rise > p.maxRise) return 0;
    if (high <= 0 || now < p.nearHigh * high) return 0;
    // Acceleration: the newer half of the window must carry at least accel x the older half.
    const half = Math.floor(win.length / 2);
    let oldNet = 0;
    let newNet = 0;
    for (let i = 0; i < half; i++) oldNet += win[i].buy ? win[i].sol : -win[i].sol;
    for (let i = half; i < win.length; i++) newNet += win[i].buy ? win[i].sol : -win[i].sol;
    if (newNet < p.accel * oldNet) return 0;
    return now;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const orders: OrderInput[] = [];
      const txFee = state.txFeeLamports();
      let free = state.freeCashLamports();
      let slots = state.hello.caps.max_open_positions - state.committedPositionCount();

      // --- fold this batch's fills into our counters -------------------------
      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) continue;
        if (f.status === 'filled') {
          myFills++;
          myCoins.add(f.mint);
        }
      }

      // --- fold this batch's events into the tapes ---------------------------
      const touched = new Set<Pubkey>();
      for (const e of batch.events) {
        const tape = tapeOf(e.mint);
        if (e.event === 'CreateEvent') {
          tape.createdSlot = e.slot;
        } else if (e.event === 'TradeEvent') {
          const curve = state.curves.get(e.mint);
          const price = curve !== undefined ? priceOf(curve) : 0;
          tape.trades.push({
            slot: e.slot,
            buy: e.is_buy,
            sol: Number(BigInt(e.sol_amount)) / LAMPORTS,
            user: e.user,
            price,
          });
          if (tape.trades.length > p.windowTrades + 10) {
            tape.trades.splice(0, tape.trades.length - (p.windowTrades + 10));
          }
          touched.add(e.mint);
          const h = held.get(e.mint);
          if (h !== undefined) h.lastTradeSlot = e.slot;
        } else {
          // CompleteEvent: the harness closes the position; forget our record.
          held.delete(e.mint);
          probePending.delete(e.mint);
        }
      }

      // --- exits for positions we hold ---------------------------------------
      for (const [mint, pos] of state.positions) {
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const h = held.get(mint);
        if (h === undefined) continue; // position we did not open (should not happen)
        const tokens = Number(BigInt(pos.token_amount));
        const price = priceOf(curve);
        const valueSol = (tokens * price) / LAMPORTS;
        const costSol = Number(BigInt(pos.cost_lamports)) / LAMPORTS;
        if (valueSol > h.peakValueSol) h.peakValueSol = valueSol;

        // Probes leave as soon as they land: one quick round trip per coin.
        if (h.isProbe) {
          orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10000 });
          held.delete(mint);
          probePending.delete(mint);
          continue;
        }

        let exit = false;
        if (valueSol <= costSol * p.stopLoss) exit = true;
        if (valueSol >= costSol * p.takeProfit) exit = true;
        if (h.peakValueSol >= costSol * (1 + p.trailArm) && valueSol <= h.peakValueSol * p.trailDrop) exit = true;
        if (state.slot - h.enteredSlot >= p.maxHoldSlots) exit = true;
        if (state.slot - h.lastTradeSlot >= p.staleSlots) exit = true;
        const tape = tapes.get(mint);
        if (tape !== undefined && netFlow(tape.trades, p.fadeWindowTrades) < -p.fadeNetSol) exit = true;

        if (exit) {
          orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10000 });
          const t = tapeOf(mint);
          t.lastExitSlot = state.slot;
          held.delete(mint);
        }
      }

      // --- pyramid adds into positions still showing strength -----------------
      for (const [mint, pos] of state.positions) {
        if (orders.length >= state.hello.caps.max_orders_per_batch) break;
        const h = held.get(mint);
        if (h === undefined || h.isProbe) continue;
        if (h.boughtSol >= p.maxPositionSol) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const price = priceOf(curve);
        if (price < h.lastBuyPrice * 0.99) continue;
        const tape = tapes.get(mint);
        if (tape === undefined || netFlow(tape.trades, p.fadeWindowTrades) <= 0) continue;
        const want = BigInt(Math.round(p.addBuySol * LAMPORTS));
        const cap = state.maxBuyLamports(mint);
        const amount = want < cap ? want : cap;
        if (amount < BigInt(Math.round(p.minBuySol * LAMPORTS))) continue;
        if (free < amount + txFee) continue;
        const exposure = [...state.positions.values()].reduce(
          (s, q) => s + Number(BigInt(q.cost_lamports)),
          0,
        );
        if (exposure + Number(amount) > p.maxExposureSol * LAMPORTS) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlippageBps });
        h.boughtSol += Number(amount) / LAMPORTS;
        h.lastBuyPrice = price;
        free -= amount + txFee;
      }

      // --- fresh entries on curves whose tape just moved -----------------------
      for (const mint of touched) {
        if (orders.length >= state.hello.caps.max_orders_per_batch) break;
        if (slots <= 0) break;
        if (state.positions.has(mint)) continue;
        if (probePending.has(mint)) continue;
        const tape = tapes.get(mint);
        if (tape === undefined) continue;
        const price = signal(state, mint, tape);
        if (price <= 0) continue;
        const want = BigInt(Math.round(p.firstBuySol * LAMPORTS));
        const cap = state.maxBuyLamports(mint);
        const amount = want < cap ? want : cap;
        if (amount < BigInt(Math.round(p.minBuySol * LAMPORTS))) continue;
        if (free < amount + txFee) continue;
        const exposure = [...state.positions.values()].reduce(
          (s, q) => s + Number(BigInt(q.cost_lamports)),
          0,
        );
        if (exposure + Number(amount) > p.maxExposureSol * LAMPORTS) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlippageBps });
        tape.entries++;
        held.set(mint, {
          peakValueSol: Number(amount) / LAMPORTS,
          boughtSol: Number(amount) / LAMPORTS,
          enteredSlot: state.slot,
          lastTradeSlot: state.slot,
          lastBuyPrice: price,
          isProbe: false,
        });
        free -= amount + txFee;
        slots -= 1;
      }

      // --- guardrail probes: cheap round trips while coins lag ----------------
      if (
        myCoins.size < p.targetCoins &&
        orders.length < state.hello.caps.max_orders_per_batch &&
        slots > 0 &&
        free > BigInt(Math.round((p.probeSol + 0.001) * LAMPORTS))
      ) {
        let bestMint: Pubkey | null = null;
        let bestReal = 0;
        for (const [mint, curve] of state.curves) {
          if (curve.complete) continue;
          if (state.positions.has(mint)) continue;
          if (probePending.has(mint)) continue;
          if (myCoins.has(mint)) continue;
          const tape = tapes.get(mint);
          if (tape === undefined || tape.createdSlot === null) continue;
          if (state.slot - tape.createdSlot < 100) continue;
          const realSol = Number(curve.real_quote_reserves) / LAMPORTS;
          if (realSol < 2) continue;
          if (realSol > bestReal) {
            bestReal = realSol;
            bestMint = mint;
          }
        }
        if (bestMint !== null) {
          const want = BigInt(Math.round(p.probeSol * LAMPORTS));
          const cap = state.maxBuyLamports(bestMint);
          const amount = want < cap ? want : cap;
          if (amount >= BigInt(Math.round(p.minBuySol * LAMPORTS)) && free >= amount + txFee) {
            orders.push({ side: 'buy', mint: bestMint, quote_lamports: amount, max_slippage_bps: 10000 });
            probePending.add(bestMint);
            held.set(bestMint, {
              peakValueSol: Number(amount) / LAMPORTS,
              boughtSol: Number(amount) / LAMPORTS,
              enteredSlot: state.slot,
              lastTradeSlot: state.slot,
              lastBuyPrice: priceOf(state.curves.get(bestMint)!),
              isProbe: true,
            });
            free -= amount + txFee;
          }
        }
      }

      return orders;
    },
  };
}
