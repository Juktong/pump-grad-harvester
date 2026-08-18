#!/usr/bin/env bash
# Full pipeline: find recent graduates -> pick most recent unstudied -> collect -> analyze -> commit.
set -e
[ -z "$RPC_URL" ] && { echo "RPC_URL not set"; exit 1; }
npm install --no-audit --no-fund 2>&1 | tail -1
node find-graduates.cjs
LATEST=$(ls -t out/graduates-*.json | head -1)
# pick the newest graduate not already in data/
PICK=$(node -e "
const fs=require('fs');
const g=JSON.parse(fs.readFileSync('$LATEST'));
const done=fs.existsSync('data')?fs.readdirSync('data').join(' '):'';
const slug=s=>s.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-\$/g,'').slice(0,40)||'token';
const pick=g.find(x=>x.name!=='?'&&!done.includes(slug(x.name)));
if(!pick){console.error('no new graduate to study');process.exit(2);}
console.log([pick.mint,pick.gradIso,pick.name,pick.symbol].join('|'));
")
IFS='|' read -r MINT GRADISO NAME SYMBOL <<< "$PICK"
echo "collecting: $NAME ($SYMBOL) $MINT graduated $GRADISO"
node collect-swaps.cjs "$MINT" "$GRADISO" "$NAME" "$SYMBOL"
DECODE=$(ls -t data/*_first*h-decode.jsonl | head -1)
STEP=$(node -e "console.log(1)") # analyze reports sampled counts; step printed by collector
node analyze.cjs "$DECODE"
OUT_DIR=data/normalized node normalize-swaps.cjs "$DECODE" --venue pumpswap --out "$(basename "$DECODE" .jsonl)" || echo "normalize skipped"
# commit results (trim any file >80MB)
find data -size +80M -name "*.json" -delete 2>/dev/null || true
git add -A out data
git -c user.email=harvester@cloud -c user.name=grad-harvester commit -m "harvest: $NAME ($SYMBOL) graduated $GRADISO" || echo "nothing to commit"
git push origin HEAD || echo "PUSH FAILED — report contents above serve as the record"
echo "PIPELINE DONE"
