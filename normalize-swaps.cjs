// Normalize any collector output into the canonical per-swap format:
// one self-describing JSONL line per swap + a .schema.json sidecar.
// The strategy consumer reads ONE format regardless of source.
//
// Usage: node normalize-swaps.cjs <input> [--venue pumpswap] [--out <name>]
// Emits: research/data/normalized/<name>.swaps.jsonl (+ .schema.json)
const fs = require("fs");
const path = require("path");

const args = process.argv.slice(2);
const INPUT = args[0];
if (!INPUT) { console.error("usage: node normalize-swaps.cjs <input> [--venue V] [--out name]"); process.exit(1); }
const venue = (args[args.indexOf("--venue") + 1] && args.includes("--venue")) ? args[args.indexOf("--venue") + 1] : "pumpswap";
const outName = args.includes("--out") ? args[args.indexOf("--out") + 1] : path.basename(INPUT).replace(/\.(json|jsonl)$/, "");
const BASE_DECIMALS = 6, QUOTE_DECIMALS = 9;

function* readRows(file) {
  const txt = fs.readFileSync(file, "utf8").trim();
  if (txt[0] === "[") { for (const r of JSON.parse(txt)) yield r; }
  else for (const l of txt.split("\n")) if (l.trim()) yield JSON.parse(l);
}

// Detect the source shape and return a normalized swap, or null if not a swap.
function normalize(r) {
  let baseTok, quoteSol, signer, owner, userDelta = null, ts = r.t, sig = r.sig ?? null, failed = r.e === true || r.failed === true;
  if (r.dBase !== undefined) {
    // raw-string shape (trades-v2 / harvester collect): dBase ÷1e6, dQuote ÷1e9
    const b = Number(r.dBase) / 10 ** BASE_DECIMALS;
    const q = Number(r.dQuote) / 10 ** QUOTE_DECIMALS;
    if (!b || !q || Math.sign(b) === Math.sign(q)) return null;
    baseTok = b; quoteSol = q; signer = r.signer; owner = r.user || r.signer;
    if (r.dUser !== undefined) userDelta = Number(r.dUser) / 10 ** BASE_DECIMALS;
  } else if (r.db !== undefined) {
    // human-float shape (v4 decode): db already tokens, dq already SOL
    const b = Number(r.db), q = Number(r.dq);
    if (r.skip || !b || !q || Math.sign(b) === Math.sign(q)) return null;
    baseTok = b; quoteSol = q; signer = r.sg; owner = r.u || r.sg;
  } else return null;
  const side = baseTok > 0 ? "sell" : "buy"; // pool gained base => holder sold
  const absBase = Math.abs(baseTok), absQuote = Math.abs(quoteSol);
  const is_router = userDelta === null ? null : Math.abs(userDelta) < absBase * 0.5;
  return {
    sig, slot: r.slot ?? null, ts, venue,
    side, base_tok: +absBase.toFixed(6), quote_sol: +absQuote.toFixed(9),
    price_sol: absBase > 0 ? absQuote / absBase : null,
    signer: signer ?? null, owner: owner ?? null, is_router, failed,
  };
}

const outDir = path.resolve(process.env.OUT_DIR || "research/data/normalized");
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, outName + ".swaps.jsonl");
const w = fs.createWriteStream(outFile);
let n = 0, buys = 0, sells = 0, withOwner = 0, withRouter = 0, minT = Infinity, maxT = 0;
for (const r of readRows(INPUT)) {
  const s = normalize(r);
  if (!s) continue;
  w.write(JSON.stringify(s) + "\n");
  n++; if (s.side === "buy") buys++; else sells++;
  if (s.owner && s.owner !== s.signer) withOwner++;
  if (s.is_router === true) withRouter++;
  minT = Math.min(minT, s.ts); maxT = Math.max(maxT, s.ts);
}
w.end();

const schema = {
  format: "canonical-swaps/v1",
  source_file: path.basename(INPUT),
  venue,
  record_count: n,
  time_range_unix: [minT, maxT],
  fields: {
    sig: "string|null — transaction signature (unique id); null if source lacked it",
    slot: "int|null — slot number for exact ordering; null if not collected (add in future collectors)",
    ts: "int — unix seconds (block time)",
    venue: "string — execution venue (pumpswap|meteora|raydium-clmm|curve)",
    side: "string — buy|sell from the token holder's perspective",
    base_tok: "float — base-token amount, human units, always positive",
    quote_sol: "float — quote (SOL) amount, human units, always positive",
    price_sol: "float — quote_sol/base_tok; SOL per token, POOL-NATIVE and timeless (no USD baked in)",
    signer: "string|null — fee payer",
    owner: "string|null — beneficial owner (falls back to signer); USE THIS for participant analysis, not signer",
    is_router: "bool|null — |owner_delta| < 0.5*base_tok => multi-hop router/arb; null if source lacked per-user delta",
    failed: "bool — transaction failed on-chain (these files are success-only unless noted)",
  },
  notes: [
    "base_decimals=6, quote_decimals=9 already applied; amounts are human units.",
    "price is in SOL; join research/data/sol_usd.json (or your own SOL/USD series) at the strategy layer for USD. Do NOT assume a fixed SOL price.",
    "success-only: upstream collectors filtered failed txs, so failed=false throughout. Future collectors should retain failed txs (bot-supernova signal).",
    "is_router is null for the human-float decode shape (per-user delta not stored); recollect with dUser to populate.",
  ],
};
fs.writeFileSync(path.join(outDir, outName + ".schema.json"), JSON.stringify(schema, null, 2));
console.log("normalized", n, "swaps (" + buys + " buy / " + sells + " sell) ->", outFile);
console.log("  beneficial-owner distinct from signer:", withOwner, "| router-flagged:", withRouter);
console.log("  schema sidecar ->", path.join(outDir, outName + ".schema.json"));
