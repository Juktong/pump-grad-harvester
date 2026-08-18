# pump-grad-harvester

Read-only research toolkit: discover recently graduated pump.fun tokens and
collect/analyze their swap history. No wallet, no trading, no secrets.

## Pipeline (run.sh)
1. `find-graduates.cjs` — newest migration-crank transactions → recent
   graduates (mint, name, graduation time), saved to `out/graduates-<date>.json`.
2. `collect-swaps.cjs <mint> <gradIso>` — page the canonical pool's signature
   index (capped), stratified-decode swaps, write gzipped index + JSONL decode
   to `data/` named `<name>_<SYMBOL>_launched-<iso>_...`.
3. `analyze.cjs <decodeFile>` — hourly histogram, buy/sell flows, users,
   price path → markdown report in `out/`.

## Conventions
- Never delete collected data; everything lands in `data/` (gzip, capped).
- Dataset naming: `<token-name>_<SYMBOL>_launched-<ISO>_<content>`.
- Requires env `RPC_URL` (a Solana RPC with archival + batch tx support).

## Caps (env-tunable)
- `MAX_PAGES` (default 300) signature pages per token (300k sigs).
- `SAMPLE` (default 6000) decoded transactions per token.
- Files > 80MB are gzipped and truncated newest-first to fit.

## Canonical EVENT output (for the strategy consumer)
`normalize-events.cjs` → `data/normalized/<name>.events.jsonl` + schema: ONE
self-describing format, `kind` ∈ swap|lp_deposit|lp_withdraw|failed|other.
Record: `{sig,slot,ts,venue,kind,side,base_tok,quote_sol,price_sol,signer,owner,
is_router,failed,instructions}`. price is SOL (pool-native; join SOL/USD at the
strategy layer). Filter `kind=='swap'` for price/flow; `lp_*` for liquidity
migration; `failed` for MEV/sniper pressure.
`activity.cjs` → `data/normalized/<name>.activity.jsonl`: per-bar
`{t,total,failed,ok,fail_rate,tx_per_min}` from the COMPLETE index — exact
fail-rate at bar granularity (the strategy-usable failed signal; `fail_rate>0.4`
= bot supernova). run.sh emits both automatically.
Collector now: retains failed txs, matches pool deltas by vault address (so LP
deposits/withdraws are captured), records per-user delta for router flagging.
