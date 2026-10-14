#!/bin/bash
# 1分見張り。作業セッションの裏で1分ごとに作業キューを確かめ、対応が要る時だけ終了して本体を起こす。
# 本体は Bash の run_in_background で走らせ、終了の知らせで起きる。AIの枠は使わない(シェルと node だけ)。
#
#   TODO_API_TOKEN=... STATE=<前回起きた内容の控え> LOG=<記録> bash scripts/queue-watch.sh
#
# 環境変数(queue-check.mjs の TODO_ACTOR・TODO_PROJECT・RECENT_MIN もそのまま渡る)
#   STATE      既定 /tmp/queue-watch.last。前回見た items の控え。控えに無い items が出た時だけ起こす
#   LOG        既定 /tmp/queue-watch.log。起こした時刻・失敗・張り直しを1行ずつ残す(反応までの時間の計測用)
#   LIMIT_SEC  既定 7000。run_in_background の上限(2時間)より前に終わり、本体が張り直す
#
# 終了コード
#   10 対応が要るタスクが、前回起こした時と違う(標準出力に queue-check.mjs の JSON)
#   0  LIMIT_SEC に達した。張り直す
set -u
dir=$(cd "$(dirname "$0")" && pwd)
state=${STATE:-/tmp/queue-watch.last}
log=${LOG:-/tmp/queue-watch.log}
limit=${LIMIT_SEC:-7000}
start=$(date +%s)
stamp() { date -u +%FT%TZ; }

while [ $(($(date +%s) - start)) -lt "$limit" ]; do
  out=$(node "$dir/queue-check.mjs")
  code=$?
  if [ "$code" -eq 10 ]; then
    # 欄と番号の組で比べる(題名の書き換えでは起こさない)
    sig=$(printf '%s' "$out" | node -e 'let s="";process.stdin.on("data",(d)=>(s+=d)).on("end",()=>console.log(JSON.parse(s).items.map((i)=>`${i.bucket}:${i.seq}`).sort().join(",")))')
    # 前回の控えに無い組が1つでもある時だけ起こす。減っただけ(着手して欄から抜けた等)では起こさない
    # (着手のたびに組の並びが変わり、新しい物が無いのに起こしていた。2026-10-14 の #185 の計測)
    prev=$(cat "$state" 2>/dev/null)
    fresh=$(printf '%s' "$sig" | tr ',' '\n' | grep -vxF -f <(printf '%s' "$prev" | tr ',' '\n') || true)
    printf '%s' "$sig" >"$state"
    if [ -n "$fresh" ]; then
      echo "$(stamp) wake $sig" >>"$log"
      echo "$out"
      exit 10
    fi
  elif [ "$code" -eq 0 ]; then
    # 空になったら控えを消す。次に同じタスクで対応が要っても起こす
    : >"$state"
  else
    echo "$(stamp) check-failed code=$code $out" >>"$log"
  fi
  sleep 60
done
echo "$(stamp) rearm" >>"$log"
exit 0
