// Analyze a decoded JSONL swap file: hourly profile, flows, users, price path.
// Usage: node analyze.cjs <decode.jsonl> [scaleStep]
const fs = require("fs");

const [FILE, STEP_S] = process.argv.slice(2);
if (!FILE) throw new Error("usage: node analyze.cjs <decode.jsonl> [scaleStep]");
const STEP = Number(STEP_S || 1);
const SOL_USD = Number(process.env.SOL_USD || 75);

const rows = fs.readFileSync(FILE, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((r) => !r.skip);
const swaps = rows.filter((r) => r.db && r.dq && Math.sign(r.db) !== Math.sign(r.dq))
  .map((r) => ({ t: r.t, side: r.db > 0 ? "sell" : "buy", tok: Math.abs(r.db), sol: Math.abs(r.dq), sg: r.sg, u: r.u, p: (Math.abs(r.dq) / Math.abs(r.db)) * SOL_USD }));
const other = rows.filter((r) => !(r.db && r.dq && Math.sign(r.db) !== Math.sign(r.dq)));

const t0 = Math.min(...rows.map((r) => r.t));
const lines = [];
const say = (s) => { console.log(s); lines.push(s); };
say("# Analysis of " + FILE);
say("decoded rows: " + rows.length + " (swaps " + swaps.length + ", other " + other.length + "), sample step x" + STEP);

// instruction type census on non-swap rows
const types = {};
for (const r of other) for (const t of r.ty || []) types[t] = (types[t] || 0) + 1;
say("\n## Non-swap instruction census (sampled counts)");
for (const [k, v] of Object.entries(types).sort((a, b) => b[1] - a[1]).slice(0, 12)) say("- " + k + ": " + v + " (~" + v * STEP + " scaled)");

// hourly profile
say("\n## Hourly profile (scaled estimates)");
say("hr | swaps | buySOL | sellSOL | net | users | price(close)");
const byH = new Map();
for (const s of swaps) {
  const h = Math.floor((s.t - t0) / 3600);
  if (!byH.has(h)) byH.set(h, { n: 0, b: 0, sl: 0, us: new Set(), p: 0 });
  const o = byH.get(h);
  o.n++; if (s.side === "buy") o.b += s.sol; else o.sl += s.sol;
  o.us.add(s.u || s.sg); o.p = s.p;
}
for (const [h, o] of [...byH.entries()].sort((a, b) => a[0] - b[0]))
  say(h + " | " + o.n * STEP + " | " + (o.b * STEP).toFixed(0) + " | " + (o.sl * STEP).toFixed(0) + " | " + ((o.b - o.sl) * STEP).toFixed(0) + " | ~" + o.us.size * STEP + " | $" + o.p.toExponential(2));

// totals & concentration
const users = new Map();
for (const s of swaps) { const k = s.u || s.sg; users.set(k, (users.get(k) || 0) + s.sol); }
const tot = [...users.values()].reduce((a, b) => a + b, 0);
const sorted = [...users.entries()].sort((a, b) => b[1] - a[1]);
say("\n## Participants (sampled)");
say("distinct users: " + users.size + " | top-5 volume share: " + ((sorted.slice(0, 5).reduce((a, x) => a + x[1], 0) / tot) * 100).toFixed(0) + "%");
const signers = new Map();
for (const s of swaps) signers.set(s.sg, (signers.get(s.sg) || new Set()).add(s.u || s.sg) && signers.get(s.sg) || signers.set(s.sg, new Set([s.u || s.sg])).get(s.sg));
// simpler relayer detection
const sgUsers = new Map();
for (const s of swaps) { if (!sgUsers.has(s.sg)) sgUsers.set(s.sg, new Set()); sgUsers.get(s.sg).add(s.u || s.sg); }
const relayers = [...sgUsers.entries()].filter(([, us]) => us.size >= 5);
const relayerVol = swaps.filter((s) => relayers.some(([r]) => r === s.sg)).reduce((a, s) => a + s.sol, 0);
say("relayers (signers fronting >=5 users): " + relayers.length + " | relayer share of volume: " + ((relayerVol / swaps.reduce((a, s) => a + s.sol, 0)) * 100).toFixed(0) + "%");

// price path
const first = swaps[0], last = swaps[swaps.length - 1];
const peak = swaps.reduce((a, s) => (s.p > a.p ? s : a));
const trough = swaps.reduce((a, s) => (s.p < a.p ? s : a));
say("\n## Price path");
say("open $" + first.p.toExponential(3) + " | peak $" + peak.p.toExponential(3) + " (+" + ((peak.p / first.p - 1) * 100).toFixed(0) + "%, at +" + ((peak.t - t0) / 3600).toFixed(1) + "h) | trough $" + trough.p.toExponential(3) + " | close $" + last.p.toExponential(3) + " (" + ((last.p / first.p - 1) * 100).toFixed(0) + "% vs open)");

const out = "out/report-" + FILE.split("/").pop().replace(/\.jsonl$/, "") + ".md";
fs.mkdirSync("out", { recursive: true });
fs.writeFileSync(out, lines.join("\n") + "\n");
console.log("\nreport ->", out);
