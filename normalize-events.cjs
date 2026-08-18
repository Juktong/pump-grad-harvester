// Normalize collector output into the canonical EVENT format (supersedes
// normalize-swaps): swaps + LP changes + failed txs, one self-describing
// line each. --index injects failed (and other) txs from the preserved
// signature index so nothing is silently dropped.
//
// Usage: node normalize-events.cjs <decode> [--index sigs.json[.gz]]
//        [--venue V] [--out name] [--from ts --to ts]
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const a = process.argv.slice(2);
const DECODE = a[0];
if (!DECODE) { console.error("usage: node normalize-events.cjs <decode> [--index sigs] [--venue V] [--out name] [--from ts --to ts]"); process.exit(1); }
const opt = (k, d) => (a.includes(k) ? a[a.indexOf(k) + 1] : d);
const venue = opt("--venue", "pumpswap");
const outName = opt("--out", path.basename(DECODE).replace(/\.(jsonl|json)$/, ""));
const indexFile = opt("--index", null);
const from = opt("--from", null) ? Number(opt("--from")) : -Infinity;
const to = opt("--to", null) ? Number(opt("--to")) : Infinity;
const BD = 6, QD = 9;

function* readRows(file) {
  const buf = fs.readFileSync(file);
  const txt = (file.endsWith(".gz") ? zlib.gunzipSync(buf) : buf).toString("utf8").trim();
  if (txt[0] === "[") { for (const r of JSON.parse(txt)) yield r; }
  else for (const l of txt.split("\n")) if (l.trim()) yield JSON.parse(l);
}

// classify a decoded row into a canonical event (or null if unusable)
function classify(r) {
  const ts = r.t, sig = r.sig ?? null, instr = r.ty || r.instruction_types || [];
  const failed = r.e === true || r.failed === true;
  let b, q, signer, owner, userDelta = null;
  if (r.dBase !== undefined) { b = Number(r.dBase) / 10 ** BD; q = Number(r.dQuote) / 10 ** QD; signer = r.signer; owner = r.user || r.signer; if (r.dUser !== undefined) userDelta = Number(r.dUser) / 10 ** BD; }
  else if (r.db !== undefined) { b = Number(r.db); q = Number(r.dq); signer = r.sg; owner = r.u || r.sg; if (r.dUserTok !== undefined) userDelta = Number(r.dUserTok); }
  else if (r.skip) { b = 0; q = 0; signer = r.sg ?? null; owner = r.u ?? null; }
  else return null;
  const absB = Math.abs(b), absQ = Math.abs(q);
  let kind, side = null, price_sol = null;
  if (failed) kind = "failed";
  else if (b && q && Math.sign(b) !== Math.sign(q)) { kind = "swap"; side = b > 0 ? "sell" : "buy"; price_sol = absB > 0 ? absQ / absB : null; }
  else if (b && q && Math.sign(b) === Math.sign(q)) kind = b > 0 ? "lp_deposit" : "lp_withdraw"; // pool vaults both grew/shrank
  else kind = "other"; // touched pool, no vault delta (route/read/adjacent)
  return {
    sig, slot: r.slot ?? null, ts, venue, kind, side,
    base_tok: +absB.toFixed(6) || 0, quote_sol: +absQ.toFixed(9) || 0, price_sol,
    signer: signer ?? null, owner: owner ?? null,
    is_router: userDelta === null ? null : Math.abs(userDelta) < absB * 0.5,
    failed, instructions: instr.length ? instr : undefined,
  };
}

const outDir = path.resolve(process.env.OUT_DIR || "research/data/normalized");
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, outName + ".events.jsonl");
const w = fs.createWriteStream(outFile);
const counts = {}; let n = 0, minT = Infinity, maxT = 0; const decodedSigs = new Set();
for (const r of readRows(DECODE)) {
  const e = classify(r);
  if (!e || e.ts < from || e.ts > to) continue;
  w.write(JSON.stringify(e) + "\n"); n++;
  counts[e.kind] = (counts[e.kind] || 0) + 1;
  if (e.sig) decodedSigs.add(e.sig);
  minT = Math.min(minT, e.ts); maxT = Math.max(maxT, e.ts);
}
// inject the COMPLETE timeline from the signature index: failed AND
// undecoded-successful, so fail-rate / activity ratios are exact (injecting
// only failed would bias them, since successful txs were merely sampled).
let injected = 0;
if (indexFile) {
  for (const s of readRows(indexFile)) {
    if (s.t < from || s.t > to) continue;
    if (decodedSigs.has(s.s)) continue;
    const kind = s.e ? "failed" : "unknown"; // unknown = successful but not in the decoded sample
    w.write(JSON.stringify({ sig: s.s, slot: null, ts: s.t, venue, kind, side: null, base_tok: 0, quote_sol: 0, price_sol: null, signer: null, owner: null, is_router: null, failed: !!s.e }) + "\n");
    injected++; counts[kind] = (counts[kind] || 0) + 1;
    minT = Math.min(minT, s.t); maxT = Math.max(maxT, s.t);
  }
}
w.end();

const schema = {
  format: "canonical-events/v1", source_decode: path.basename(DECODE), source_index: indexFile ? path.basename(indexFile) : null,
  venue, record_count: n + injected, kinds: counts, time_range_unix: [minT === Infinity ? null : minT, maxT || null],
  fields: {
    kind: "string — swap | lp_deposit | lp_withdraw | failed | other. FILTER on this: kind=='swap' for price/flow; 'failed' for MEV/sniper pressure; 'lp_*' for liquidity migration.",
    failed: "bool — tx failed on-chain. failed events carry no amounts (nothing executed); their signal is COUNT and TIMING (bot-supernova / MEV competition).",
    side: "string|null — buy|sell (swaps only)",
    base_tok: "float — base token, human units, >=0 (0 for failed/other)",
    quote_sol: "float — SOL, human units, >=0",
    price_sol: "float|null — SOL per token, pool-native (swaps only); join SOL/USD at strategy layer",
    "lp_deposit/lp_withdraw": "both pool vaults moved the same direction; deposit=vaults grew, withdraw=vaults shrank",
    owner: "beneficial owner (use for participant analysis, not signer)",
    is_router: "bool|null — multi-hop arb; null if per-user delta absent",
    instructions: "string[]|undefined — parsed instruction types when decoded",
  },
  notes: [
    "Events, not just swaps: this file records liquidity changes and failed attempts as first-class rows.",
    "Failed events injected from the signature index have sig+ts only (not decoded) — enough for fail-rate/MEV features at any bar granularity.",
    "Old decodes (CLAP trades-v2) pre-filtered LP+failed at collection, so those files yield swaps only; recollect with the upgraded collector to capture LP + failed with full detail.",
  ],
};
fs.writeFileSync(path.join(outDir, outName + ".schema.json"), JSON.stringify(schema, null, 2));
console.log("events ->", outFile);
console.log("  kinds:", JSON.stringify(counts), injected ? "(+" + injected + " failed injected from index)" : "");
