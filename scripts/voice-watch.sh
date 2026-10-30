#!/bin/bash
# 聞き取り(#398)の1分見張り。聞き取りAIのセッションの裏で1分ごとに処理待ちの会話の数を確かめ、
# 処理待ちがある時だけ終了して本体を起こす。数だけを読み、全文は読まない。AIの枠は使わない(シェルと node だけ)。
#
#   TODO_API_TOKEN=... STATE=<前回起こした時の控え> LOG=<記録> bash scripts/voice-watch.sh
#
# 環境変数
#   TODO_URL       既定 https://sumiyoshi-todo.fly.dev
#   VOICE_ACTOR    既定 claude-code:voice
#   STATE          既定 /tmp/voice-watch.last。前回起こした時の「数 時刻」
#   LOG            既定 /tmp/voice-watch.log。起こした時刻・失敗・張り直しを1行ずつ残す
#   LIMIT_SEC      既定 7000。run_in_background の上限(2時間)より前に終わり、本体が張り直す
#   INTERVAL_SEC   既定 60。確かめる間隔(テストで短くする)
#   RETRY_SEC      既定 1800。同じ数のままなら、前に起こしてからこの秒数は起こさない
#                  (要約に失敗した会話が残っても、1分ごとに起こし続けない)
#
# 終了コード
#   10 処理待ちの会話がある(標準出力に {"pending":N})
#   0  LIMIT_SEC に達した。張り直す
set -u
state=${STATE:-/tmp/voice-watch.last}
log=${LOG:-/tmp/voice-watch.log}
limit=${LIMIT_SEC:-7000}
interval=${INTERVAL_SEC:-60}
retry=${RETRY_SEC:-1800}
start=$(date +%s)
stamp() { date -u +%FT%TZ; }

count() {
  node -e '
    const base = (process.env.TODO_URL || "https://sumiyoshi-todo.fly.dev").replace(/\/$/, "");
    fetch(`${base}/api/voice/pending`, {
      headers: { Authorization: `Bearer ${process.env.TODO_API_TOKEN}`, "X-Actor-Id": process.env.VOICE_ACTOR || "claude-code:voice" },
      signal: AbortSignal.timeout(30_000),
    })
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const n = (await r.json()).pending;
        if (!Number.isInteger(n)) throw new Error("pending が数ではありません");
        console.log(n);
      })
      .catch((e) => {
        console.log(String(e.message || e));
        process.exit(1);
      });
  '
}

while [ $(($(date +%s) - start)) -lt "$limit" ]; do
  if n=$(count); then
    if [ "$n" -gt 0 ]; then
      read -r prev_n prev_at <"$state" 2>/dev/null || { prev_n=""; prev_at=0; }
      now=$(date +%s)
      if [ "$n" != "$prev_n" ] || [ $((now - ${prev_at:-0})) -ge "$retry" ]; then
        echo "$n $now" >"$state"
        echo "$(stamp) wake pending=$n" >>"$log"
        echo "{\"pending\":$n}"
        exit 10
      fi
    else
      # 空になったら控えを消す。次に同じ数でも起こす
      : >"$state"
    fi
  else
    echo "$(stamp) check-failed $n" >>"$log"
  fi
  sleep "$interval"
done
echo "$(stamp) rearm" >>"$log"
exit 0
