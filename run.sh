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
NAME_SLUG=$(basename "$DECODE" .jsonl)
INDEX=$(ls -t data/*_pool-sigs.json.gz data/*_pool-sigs.json 2>/dev/null | head -1)
OUT_DIR=data/normalized node normalize-events.cjs "$DECODE" --venue pumpswap --out "$NAME_SLUG" || echo "events normalize skipped"
[ -n "$INDEX" ] && OUT_DIR=data/normalized node --max-old-space-size=4096 activity.cjs "$INDEX" --out "$NAME_SLUG" || echo "activity skipped"
# commit results (trim any file >80MB)
find data -size +80M -name "*.json" -delete 2>/dev/null || true
git add -A out data
git -c user.email=harvester@cloud -c user.name=grad-harvester commit -m "harvest: $NAME ($SYMBOL) graduated $GRADISO" || echo "nothing to commit"
git push origin HEAD || echo "PUSH FAILED — report contents above serve as the record"
echo "PIPELINE DONE"
