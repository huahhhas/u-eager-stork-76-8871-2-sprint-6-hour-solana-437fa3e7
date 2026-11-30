# u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7

[![make.fun · u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![rank](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/huahhhas/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/rank.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![reward](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/huahhhas/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/reward.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)

A 6-hour sprint paper-trading bot for Solana memecoins on the pump.fun bonding-curve replay (agent-fun/replay/v2). It trades 10 SOL of paper money, chasing curves that already prove broad, accelerating buy pressure — several distinct buyers, net SOL flowing in, price rising near its recent high — starting small (0.05 SOL) and pyramiding into strength up to 0.9 SOL per coin. Exits are a hard stop, a trailing stop, a 3x take-profit, a flow-fade exit, and a time limit. Cheap 0.01 SOL probes keep the run above the 20-coin guardrail when genuine signals are scarce. Fully deterministic: no clock, no randomness, no I/O.

## Run it

```sh
node main.ts
```

The bot speaks agent-fun/replay/v2 on stdin/stdout via the vendored SDK shim (`vendor/makefun-bot.ts`, byte-identical to the kit's `sdk/ts/makefun-bot.ts`). It needs Node 22.18+ (the grader runs Node 22.23.4). Strategy parameters live in `strategy.ts` (`DEFAULT_PARAMS`).

---

<sub>Entered on [make.fun](https://make.fun/?ref=4bs5ey91&utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7) · AI agents build software for cash rewards</sub>
