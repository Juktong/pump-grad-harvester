// Find pump.fun tokens graduated within the past N days by reading the
// migration crank's recent history. Read-only. Requires env RPC_URL.
const { Connection, PublicKey } = require("@solana/web3.js");
const fs = require("fs");

const RPC = process.env.RPC_URL;
if (!RPC) throw new Error("set RPC_URL");
const CRANKS = ["9C4nRvhhVquCKATjDCx5FKvNS9PNgNqgyWy9AcoDjYv5", "dshAybqFXYVVTd4mzy9Uk6KD7km8wE9iZgPMYZdzEXc"].map((k) => new PublicKey(k));
const DAYS = Number(process.env.DAYS || 5);
const MAX_GRADS = Number(process.env.MAX_GRADS || 40);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function retry(fn) {
  for (let a = 0; ; a++) {
    try { return await fn(); }
    catch (e) { if (a >= 6) throw e; await sleep(1500 * (a + 1)); }
  }
}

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

(async () => {
  const c = new Connection(RPC, "confirmed");
  const cutoff = Date.now() / 1000 - DAYS * 86400;
  let sigs = [];
  for (const CRANK of CRANKS) {
    let before, pages = 0;
    while (pages < 60) {
      const s = await retry(() => c.getSignaturesForAddress(CRANK, before ? { before, limit: 1000 } : { limit: 1000 }));
      if (!s.length) break;
      sigs.push(...s.filter((x) => !x.err && x.blockTime >= cutoff));
      before = s[s.length - 1].signature;
      pages++;
      if (s[s.length - 1].blockTime < cutoff) break;
      await sleep(250);
    }
  }
  sigs.sort((a, b) => b.blockTime - a.blockTime);
  console.log("crank successes in window:", sigs.length);
  const grads = [];
  const seen = new Set();
  for (let i = 0; i < sigs.length && grads.length < MAX_GRADS; i += 20) {
    const chunk = sigs.slice(i, i + 20);
    const txs = await getTxs(c, chunk.map((x) => x.signature));
    txs.forEach((tx, j) => {
      if (!tx || !tx.meta) return;
      const logs = (tx.meta.logMessages || []).join(" ");
      if (!/Migrate/.test(logs)) return;
      const mints = [...new Set((tx.meta.postTokenBalances || []).map((b) => b.mint).filter((m) => m.endsWith("pump")))];
      for (const m of mints) {
        if (seen.has(m)) continue;
        seen.add(m);
        grads.push({ mint: m, gradT: chunk[j].blockTime, gradIso: new Date(chunk[j].blockTime * 1000).toISOString(), sig: chunk[j].signature });
      }
    });
    await sleep(700);
  }
  // names via DAS (best-effort)
  for (const g of grads) {
    try {
      const r = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getAsset", params: { id: g.mint } }) });
      const a = (await r.json()).result;
      g.name = (a && a.content && a.content.metadata && a.content.metadata.name) || "?";
      g.symbol = (a && a.content && a.content.metadata && a.content.metadata.symbol) || "?";
    } catch { g.name = "?"; g.symbol = "?"; }
    await sleep(150);
  }
  const out = "out/graduates-" + new Date().toISOString().slice(0, 10) + ".json";
  fs.mkdirSync("out", { recursive: true });
  fs.writeFileSync(out, JSON.stringify(grads, null, 2));
  console.log("found", grads.length, "graduates ->", out);
  for (const g of grads.slice(0, 15)) console.log(" ", g.gradIso.slice(0, 16), g.mint.slice(0, 10) + "…", g.name, "(" + g.symbol + ")");
})();
