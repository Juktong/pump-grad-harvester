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

## Canonical per-swap output (for the strategy consumer)
`normalize-swaps.cjs` converts any decode into `data/normalized/<name>.swaps.jsonl`
+ `.schema.json` sidecar. ONE self-describing format regardless of collector:
`{sig, slot, ts, venue, side, base_tok, quote_sol, price_sol, signer, owner,
is_router, failed}`. price is SOL (pool-native, no USD baked in) — join a
SOL/USD series at the strategy layer. run.sh emits this automatically.
