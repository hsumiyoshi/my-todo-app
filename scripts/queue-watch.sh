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
#   INTERVAL_SEC 既定 60。確かめる間隔(テストで短くする)
#   QUIET      既定は空(休まない)。「0-7」なら QUIET_TZ の 0時〜7時は見張らない(#185 で夜は止めると決めた)
#   QUIET_TZ   既定 Asia/Tokyo
#
# 終了コード
#   10 対応が要るタスクが、前回起こした時と違う(標準出力に queue-check.mjs の JSON)
#   0  LIMIT_SEC に達した。張り直す
#   20 休む時間に入った。標準出力に、休みが明ける時刻(UTC、ISO形式)を出す。本体はその時刻に張り直す
#      (休む間は1分ごとの問い合わせが無いので、アプリのサーバーも休める)
set -u
dir=$(cd "$(dirname "$0")" && pwd)
state=${STATE:-/tmp/queue-watch.last}
log=${LOG:-/tmp/queue-watch.log}
limit=${LIMIT_SEC:-7000}
interval=${INTERVAL_SEC:-60}
quiet=${QUIET:-}
qtz=${QUIET_TZ:-Asia/Tokyo}
start=$(date +%s)
stamp() { date -u +%FT%TZ; }

# 休む時間なら、明ける時刻(UTC)を出して 0 を返す
quiet_until() {
  [ -n "$quiet" ] || return 1
  local from=${quiet%-*} to=${quiet#*-} h
  h=$((10#$(TZ=$qtz date +%H)))
  if [ "$from" -le "$to" ]; then
    [ "$h" -ge "$from" ] && [ "$h" -lt "$to" ] || return 1
  else
    # 22-6 のように日をまたぐ指定
    [ "$h" -ge "$from" ] || [ "$h" -lt "$to" ] || return 1
  fi
  # 明ける時刻: 今日の to 時。過ぎていれば明日の to 時
  local today end
  today=$(TZ=$qtz date +%F)
  end=$(TZ=$qtz date -d "$today $to:00" +%s)
  [ "$end" -le "$(date +%s)" ] && end=$(TZ=$qtz date -d "$today $to:00 +1 day" +%s)
  date -u -d "@$end" +%FT%TZ
}

while [ $(($(date +%s) - start)) -lt "$limit" ]; do
  if until=$(quiet_until); then
    echo "$(stamp) quiet until $until" >>"$log"
    echo "$until"
    exit 20
  fi
  out=$(node "$dir/queue-check.mjs")
  code=$?
  if [ "$code" -eq 10 ]; then
    # 欄・番号・人間の最新の発言の時刻の組で比べる(題名の書き換えでは起こさない)。
    # 時刻を足したのは #296: 差し戻しの欄に居続けるタスクへ人間が2件書いても、組が変わらず起きなかった
    sig=$(printf '%s' "$out" | node -e 'let s="";process.stdin.on("data",(d)=>(s+=d)).on("end",()=>console.log(JSON.parse(s).sig))')
    # 前回の控えに無い組が1つでもある時だけ起こす。減っただけ(着手して欄から抜けた等)では起こさない
    # (着手のたびに組の並びが変わり、新しい物が無いのに起こしていた。2026-10-14 の #185 の計測)
    prev=$(cat "$state" 2>/dev/null)
    fresh=$(printf '%s' "$sig" | tr ',' '\n' | grep -vxF -f <(printf '%s' "$prev" | tr ',' '\n') || true)
    # 時刻が消えただけの組(AIが返信し、人間の発言が「AIの後」でなくなった)は新しい物とみなさない
    keys=$(printf '%s' "$prev" | tr ',' '\n' | sed 's/@.*//')
    fresh=$(printf '%s\n' "$fresh" | while read -r e; do
      case "$e" in "") continue ;; *@*) ;; *) printf '%s\n' "$keys" | grep -qxF "$e" && continue ;; esac
      printf '%s\n' "$e"
    done)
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
  sleep "$interval"
done
echo "$(stamp) rearm" >>"$log"
exit 0
