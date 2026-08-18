// Collect the swap history of a graduated pump.fun token: page the pool's
// signature index (capped) and stratified-decode swaps into JSONL.
// Usage: node collect-swaps.cjs <mint> <gradIso> [name] [symbol]
const { Connection, PublicKey } = require("@solana/web3.js");
const { canonicalPumpPoolPda, poolV2Pda } = require("@pump-fun/pump-swap-sdk");
const { getAssociatedTokenAddressSync } = require("@solana/spl-token");
const fs = require("fs");
const zlib = require("zlib");

const RPC = process.env.RPC_URL;
if (!RPC) throw new Error("set RPC_URL");
const [MINT_S, GRAD_ISO, NAME = "unknown", SYMBOL = "?"] = process.argv.slice(2);
if (!MINT_S) throw new Error("usage: node collect-swaps.cjs <mint> <gradIso> [name] [symbol]");
const MINT = new PublicKey(MINT_S);
const GRAD_T = GRAD_ISO ? Date.parse(GRAD_ISO) / 1000 : 0;
const MAX_PAGES = Number(process.env.MAX_PAGES || 300);
const SAMPLE = Number(process.env.SAMPLE || 6000);
const WINDOW_H = Number(process.env.WINDOW_H || 12);

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "token";
const base = "data/" + slug(NAME) + "_" + SYMBOL.replace(/[^A-Za-z0-9]/g, "") + "_graduated-" + (GRAD_ISO || "unknown").replace(/[:]/g, "").slice(0, 16);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function retry(fn) { for (let a = 0; ; a++) { try { return await fn(); } catch (e) { if (a >= 6) throw e; await sleep(1500 * (a + 1)); } } }

async function getTxs(c, sigs2) {
  try {
    return await retry(() => c.getParsedTransactions(sigs2, { maxSupportedTransactionVersion: 0 }));
  } catch (e) {
    // batch-hostile RPC: fall back to singles
    const out = [];
    for (const s of sigs2) {
      try { out.push(await retry(() => c.getParsedTransaction(s, { maxSupportedTransactionVersion: 0 }))); }
      catch { out.push(null); }
      await sleep(220);
    }
    return out;
  }
}

const unwrap = (r) => (Array.isArray(r) ? r[0] : r);

(async () => {
  const c = new Connection(RPC, "confirmed");
  // pool discovery via SDK derivations (canonical, then v2), verified live.
  const candidates = [unwrap(canonicalPumpPoolPda(MINT)), unwrap(poolV2Pda(MINT))];
  let pool = null;
  for (const cand of candidates) {
    const info = await retry(() => c.getAccountInfo(cand));
    if (info) { pool = cand; break; }
  }
  if (!pool) throw new Error("no pool found for mint (not graduated to pump-amm?)");
  const WSOL = new PublicKey("So11111111111111111111111111111111111111112");
  const baseVault = getAssociatedTokenAddressSync(MINT, pool, true).toBase58();
  const quoteVault = getAssociatedTokenAddressSync(WSOL, pool, true).toBase58();
  console.log("pool:", pool.toBase58(), "| base vault:", baseVault.slice(0,8), "| quote vault:", quoteVault.slice(0,8));

  let before, all = [], pages = 0;
  for (; pages < MAX_PAGES; pages++) {
    const s = await retry(() => c.getSignaturesForAddress(pool, before ? { before, limit: 1000 } : { limit: 1000 }));
    if (!s.length) break;
    all.push(...s.map((x) => ({ s: x.signature, t: x.blockTime, e: x.err !== null })));
    before = s[s.length - 1].signature;
    if (GRAD_T && s[s.length - 1].blockTime < GRAD_T - 300) break;
    if (pages % 25 === 0) console.log("page", pages, "total", all.length, "oldest", new Date(all[all.length - 1].t * 1000).toISOString());
    await sleep(220);
  }
  console.log("index:", all.length, "sigs; oldest", new Date(all[all.length - 1].t * 1000).toISOString());
  fs.mkdirSync("data", { recursive: true });
  fs.writeFileSync(base + "_pool-sigs.json.gz", zlib.gzipSync(JSON.stringify(all), { level: 9 }));

  const start = GRAD_T || all[all.length - 1].t;
  const end = start + WINDOW_H * 3600;
  // keep BOTH successful and failed txs: failed carry the MEV/sniper signal
  const window = all.filter((x) => x.t >= start && x.t <= end).sort((a, b) => a.t - b.t);
  const head = window.filter((x) => x.t <= start + 180);
  const tail = window.filter((x) => x.t > start + 180);
  const step = Math.max(1, Math.floor(tail.length / Math.max(1, SAMPLE - head.length)));
  const sample = [...head.slice(0, 2500), ...tail.filter((_, i) => i % step === 0)];
  console.log("window", window.length, "sample", sample.length, "step", step);

  const outFile = base + "_first" + WINDOW_H + "h-decode.jsonl";
  const poolStr = pool.toBase58();
  for (let i = 0; i < sample.length; i += 20) {
    const chunk = sample.slice(i, i + 20);
    let txs = [];
    try { txs = await getTxs(c, chunk.map((x) => x.s)); } catch { txs = []; }
    const lines = [];
    for (let j = 0; j < chunk.length; j++) {
      const tx = txs[j];
      if (!tx || !tx.meta) { lines.push(JSON.stringify({ t: chunk[j].t, e: chunk[j].e, skip: 1 })); continue; }
      const keys = tx.transaction.message.accountKeys;
      const types = [...new Set((tx.meta.logMessages || []).filter((l) => l.includes("Instruction:")).map((l) => l.split("Instruction: ")[1]))];
      const signer = keys.find((k) => k.signer);
      let db = 0, dq = 0, u = null, ud = 0;
      for (const b of tx.meta.postTokenBalances || []) {
        const pre = (tx.meta.preTokenBalances || []).find((p) => p.accountIndex === b.accountIndex);
        const delta = Number(b.uiTokenAmount.uiAmountString || 0) - Number(pre ? pre.uiTokenAmount.uiAmountString || 0 : 0);
        if (!delta) continue;
        // pump-amm vaults are OWNED BY the pool (not standard ATAs) — match owner===pool,
        // split base/quote by mint. Verified against live swaps; ATA-match found 0 swaps.
        if (b.owner === poolStr) { if (b.mint === MINT_S) db += delta; else dq += delta; }
        else if (b.mint === MINT_S && Math.abs(delta) > Math.abs(ud)) { ud = delta; u = b.owner; }
      }
      lines.push(JSON.stringify({ t: chunk[j].t, e: chunk[j].e, ty: types, sg: signer ? signer.pubkey.toBase58() : "?", u, dUserTok: Math.round(ud), db: Math.round(db), dq: Number(dq.toFixed(9)) }));
    }
    fs.appendFileSync(outFile, lines.join("\n") + "\n");
    if (i % 1000 < 20) console.log("decoded", i, "/", sample.length);
    await sleep(650);
  }
  console.log("DONE ->", outFile, "and", base + "_pool-sigs.json.gz");
})();
