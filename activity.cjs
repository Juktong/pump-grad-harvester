// Per-bar activity/failure feature from the COMPLETE signature index.
// The index records every tx (failed + successful) with timestamps, so this
// gives exact fail-rate / throughput at bar granularity — the strategy-usable
// form of the failed-tx signal — without a giant per-event file.
//
// Usage: node activity.cjs <index.json[.gz]> [--bar 300] [--out name]
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const a = process.argv.slice(2);
const INDEX = a[0];
if (!INDEX) { console.error("usage: node activity.cjs <index.json[.gz]> [--bar 300] [--out name]"); process.exit(1); }
const BAR = Number(a.includes("--bar") ? a[a.indexOf("--bar") + 1] : 300);
const outName = a.includes("--out") ? a[a.indexOf("--out") + 1] : path.basename(INDEX).replace(/\.(json|gz)+$/g, "");

const buf = fs.readFileSync(INDEX);
const rows = JSON.parse((INDEX.endsWith(".gz") ? zlib.gunzipSync(buf) : buf).toString("utf8"));
const bars = new Map();
for (const r of rows) {
  const k = Math.floor(r.t / BAR) * BAR;
  let o = bars.get(k);
  if (!o) { o = { t: k, total: 0, failed: 0 }; bars.set(k, o); }
  o.total++; if (r.e) o.failed++;
}
const outDir = path.resolve(process.env.OUT_DIR || "research/data/normalized");
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, outName + ".activity.jsonl");
const w = fs.createWriteStream(outFile);
const sorted = [...bars.values()].sort((x, y) => x.t - y.t);
for (const o of sorted) {
  w.write(JSON.stringify({ t: o.t, total: o.total, failed: o.failed, ok: o.total - o.failed, fail_rate: +(o.failed / o.total).toFixed(4), tx_per_min: +(o.total / (BAR / 60)).toFixed(1) }) + "\n");
}
w.end();
fs.writeFileSync(path.join(outDir, outName + ".activity.schema.json"), JSON.stringify({
  format: "bar-activity/v1", source_index: path.basename(INDEX), bar_seconds: BAR, bars: sorted.length,
  total_tx: rows.length, total_failed: rows.filter((r) => r.e).length,
  fields: { t: "bar start (unix s)", total: "all txs touching pool", failed: "failed txs", ok: "successful", fail_rate: "failed/total (>0.4 = bot supernova)", tx_per_min: "throughput" },
  note: "Derived from the complete signature index — exact, no sampling. This is the strategy-usable form of the failed-tx signal; join to bars by t.",
}, null, 2));
console.log("activity ->", outFile, "|", sorted.length, "bars |", rows.length.toLocaleString(), "tx,", rows.filter((r) => r.e).length.toLocaleString(), "failed");
