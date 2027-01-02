#!/bin/bash
# E2E テストを流す。ビルド済みの .next/standalone を、空の DB で起動してから実行する。
# 台帳の状態を共有すると互いに干渉する組があるので、組ごとに DB を作り直す。
#
#   npm run build && cp -r .next/static .next/standalone/.next/ && cp -r public .next/standalone/
#   bash scripts/e2e/run.sh            # 全部
#   bash scripts/e2e/run.sh r5api      # 1本だけ(e2e 用の台帳で)
#
# Chromium の場所は CHROMIUM_PATH で変えられる(既定 /opt/pw-browsers/chromium)
set -u
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PORT="${E2E_PORT:-4024}"
export E2E_BASE="http://127.0.0.1:${PORT}"
export E2E_PASSWORD="testpass"
export E2E_TOKEN="testtoken"
# サーバー・種まき・テストの台本を、本番(fly.toml の TZ)と同じ日本時間で動かす。
# UTC のままだと、日本時間の0〜9時にサーバーと画面で「今日」がずれ、画面の組み立てで文字が食い違う(React のエラー #418)。
# サーバーだけ日本時間にすると、台本が UTC で数えた「明日」とずれる(r2ui が落ちた)
export TZ=Asia/Tokyo
# 夜の届け方(#1748)の組だけは、今が夜の3時台になる時刻の地域で動かす(いつ流しても、夜の画面を確かめられるように)。
# その組を始める時に数える(初めに1回だけ数えると、全部を流す間に時刻が進み、4時台になって落ちた)
# 今夜の順番(#1759)の組は、同じやり方で、今が夜の21時台になる時刻の地域で動かす
hour_tz() { node -e 'const o = ((Number(process.argv[1]) - new Date().getUTCHours() + 36) % 24) - 12; console.log(o === 0 ? "Etc/GMT" : `Etc/GMT${o > 0 ? "-" : "+"}${Math.abs(o)}`)' "$1"; }
mkdir -p "$ROOT/scripts/e2e/out"
FAILED=0
# 途中で止めても(Ctrl-C・ポートが使用中で抜けた時)、組のサーバーと DB のフォルダを残さない
pid=""
dir=""
cleanup() {
  if [ -n "$pid" ]; then kill "$pid" 2>/dev/null; fi
  if [ -n "$dir" ]; then rm -rf "$dir"; fi
}
trap cleanup EXIT
trap 'exit 130' INT TERM

# 組: "台帳の種類:テスト..."。e2e = scripts/e2e/seed.mjs、ui = scripts/ui-check/seed.mjs
SETS=(
  "e2e:r4api r3api r2api r3ui r3fix fab b23 vv322 vv333 vv342"
  "e2e:r2ui"
  "e2e:b4"
  "e2e:r5api"
  "e2e:r8net"
  "e2e:r10net"
  "e2e:r13api"
  "e2e:r13net"
  "e2e:r14net"
  "e2e:r15net"
  "e2e:r18net"
  "e2e:r19net"
  "e2e:r25net"
  "e2e:capture"
  "e2e:w296"
  "e2e:sec329"
  "e2e:d331"
  "e2e:aj345"
  "e2e:r27"
  "e2e:ip355"
  "e2e:tb346"
  "e2e:pl359"
  "e2e:st359"
  "e2e:lh359"
  "e2e:tl370"
  "e2e:tl652"
  "e2e:rp653"
  "e2e:st666"
  "e2e:st671"
  "e2e:tk644"
  "e2e:tl451"
  "e2e:tl454"
  "e2e:tl472"
  "e2e:rc473"
  "e2e:tl473"
  "e2e:lk480"
  "e2e:lp493"
  "e2e:lp494"
  "e2e:lp495"
  "e2e:lp496"
  "e2e:ld457"
  "e2e:pr458"
  "e2e:wa460"
  "e2e:vv379"
  "e2e:th380"
  "e2e:sd380"
  "e2e:ok382"
  "e2e:ch1156"
  "e2e:ch1177"
  "e2e:sk1225"
  "e2e:es1245"
  "e2e:tm1510"
  "e2e:hd1512"
  "e2e:pg1514"
  "e2e:pc1524"
  "e2e:nm1501"
  "e2e:ts1531"
  "e2e:es1539"
  "e2e:hz1549"
  "e2e:cl1261"
  "e2e:cl1261b"
  "e2e:cs1336"
  "e2e:cb1348"
  "e2e:st1754"
  "e2e:hs1371"
  "e2e:rf1429"
  "e2e:dr1439"
  "e2e:td1477"
  "e2e:td1478"
  "e2e:gl1483"
  "e2e:tr1485"
  "e2e:cp1486"
  "e2e:as384"
  "e2e:so390"
  "e2e:mg397"
  "e2e:sg401"
  "e2e:vc398"
  "e2e:lf406"
  "e2e:r28"
  "e2e:ph427"
  "e2e:cp435"
  "e2e:lf439"
  "e2e:hl445"
  "e2e:ap446"
  "e2e:wk448"
  "e2e:lf497"
  "e2e:lv1203"
  "e2e:ho1202"
  "e2e:bm518"
  "e2e:bb519"
  "e2e:tb566"
  "e2e:sa576"
  "e2e:jr596"
  "e2e:ux632"
  "e2e:find637"
  "e2e:fr640"
  "e2e:pin705"
  "e2e:wi707"
  "e2e:mw708"
  "e2e:nl711"
  "e2e:cp713"
  "e2e:rp714"
  "e2e:al32"
  "e2e:tr729"
  "e2e:rl732"
  "e2e:cb740"
  "e2e:sp737"
  "e2e:th736"
  "e2e:wk743"
  "e2e:md806"
  "e2e:rf807"
  "e2e:ap1338"
  "e2e:pr1365"
  "e2e:dc1370"
  "e2e:ai814"
  "e2e:ai750"
  "e2e:tf752"
  "e2e:gl766"
  "e2e:nm832"
  "e2e:rp871"
  "e2e:ub877"
  "e2e:np878"
  "e2e:ph886"
  "e2e:pt891"
  "e2e:cx899"
  "e2e:it893"
  "e2e:ia900"
  "e2e:tr892"
  "e2e:tr1072"
  "e2e:pk906"
  "e2e:li991"
  "e2e:sc992"
  "e2e:ad998"
  "e2e:bm1018"
  "e2e:mn1936"
  "e2e:dd1021"
  "e2e:rf1023"
  "e2e:tb1052"
  "e2e:cr1058"
  "e2e:sd1792"
  "e2e:tk1816"
  "e2e:fl1794"
  "e2e:mv1794"
  "e2e:at1794"
  "e2e:rj1811"
  "e2e:qa1811"
  # 写真アプリの動画を、「写真」のボタンから選ぶ(#1815)
  "e2e:vd1815"
  # 添付の大きさと数の上限を外す(#1818)
  "e2e:nl1818"
  "e2e:ar1061"
  "e2e:it1092"
  "e2e:tb1095"
  "e2e:mx1096"
  "e2e:tr1100"
  "e2e:tr1176"
  "e2e:rz1111"
  "e2e:rd1123"
  "e2e:nb1624"
  "e2e:dp1625"
  "e2e:sg1625"
  "e2e:st1625"
  "e2e:hd1629"
  "e2e:as1758"
  "e2e:sw1788"
  "e2e:rc1215"
  "e2e:nt1716"
  "e2e:ds1740"
  "e2e:pt1122"
  "e2e:wb1122"
  "e2e:pn1122"
  "e2e:rs1122"
  "e2e:vc1131"
  "e2e:vh1131"
  "e2e:as1138"
  "e2e:pl1228"
  "e2e:ac1227"
  "e2e:cm1564"
  "e2e:cw1590"
  # 頼み事を秘書に渡す(#1826)
  "e2e:fv1826"
  "e2e:mv1831"
  # 声の会話(#1825)
  "e2e:lv1825"
  "e2e:vo1846"
  "e2e:vm1852"
  "e2e:vr1859"
  "e2e:mind1923"
  # 声の会話を、秘書が自分から仕切る(#1837)・書いた人の名前(#1838)
  "e2e:ld1837"
  "e2e:hf1597"
  "e2e:nt1748"
  "e2e:ev1759"
  "e2e:td1743"
  # 文の中の番号の題名(#1753)・頭の地図(#1744)
  "e2e:rt1753"
  "e2e:mp1744"
  # 道筋(#1757)
  "e2e:pa1757"
  "e2e:mw1757"
  # 毎日の物の、自動の旗(#1783)
  "e2e:dm1783"
  # 前の晩に選んだタスクを、次の朝の今日やるに入れる(#1834)
  "e2e:nd1834"
  # AI の画面の行に、「今日やる」の印(#1784)
  "e2e:ts1784"
  # 今日やるの候補(#1781)
  "e2e:cd1781"
  # 今週の目標を、計画の節目から出す(#1776)
  "e2e:ms1776"
  # ホームの上の帯を、PC では残す(#1791)
  "e2e:hb1791"
  # 答えた質問の全文(#1785)
  "e2e:aq1785"
  # 続けて押した時の押し間違い(36回目のレビュー)
  "e2e:tg36"
  "ui:r4ui"
)
# どの組にも入っていないテストは失敗にする(新しいテストを足して SETS に書き忘れると、黙って流れない)
REGISTERED=" $(printf '%s ' "${SETS[@]}" | sed 's/[a-z0-9]*://g') "
for f in "$ROOT"/scripts/e2e/*.mjs; do
  name="$(basename "$f" .mjs)"
  [ "$name" = "seed" ] && continue
  case "$REGISTERED" in
    *" $name "*) ;;
    *) echo "未登録の E2E: scripts/e2e/${name}.mjs を run.sh の SETS に入れてください" >&2; FAILED=$((FAILED + 1)) ;;
  esac
done
if [ $# -gt 0 ]; then SETS=("e2e:$*"); fi

for group in "${SETS[@]}"; do
  seed="${group%%:*}"
  suites="${group#*:}"
  # 前の組のサーバーが残っていると、別の台帳に対してテストしてしまう
  if curl -s -o /dev/null "$E2E_BASE/login"; then
    echo "ポート ${PORT} が使用中です。前のサーバーを止めてから実行してください" >&2
    exit 2
  fi
  dir="$(mktemp -d)"
  export E2E_DB="$dir/e2e.db"
  case "$suites" in
    nt1748) TZ="$(hour_tz 3)" ;;
    ev1759) TZ="$(hour_tz 21)" ;;
    # 今日やるの候補(#1781)は、朝4時から20時までだけ出る
    cd1781|st1754) TZ="$(hour_tz 10)" ;;
    *) TZ=Asia/Tokyo ;;
  esac
  export TZ
  (cd "$ROOT/.next/standalone" && PORT="$PORT" HOSTNAME=127.0.0.1 DATABASE_PATH="$E2E_DB" \
    APP_PASSWORD="$E2E_PASSWORD" API_TOKEN="$E2E_TOKEN" SESSION_SECRET="e2e-secret-e2e-secret-e2e-secret-12" VOICE_GAP_SEC=3 LIFELOG_WEATHER=off LIFELOG_PLACES_FILE="$ROOT/places/kanto.bin.gz" \
    DUO_VIEW_KEY="e2e-view-key" DUO_BASE_URL="http://127.0.0.1:${DUO_MOCK_PORT:-4025}" \
    OMI_API_BASE="http://127.0.0.1:${OMI_MOCK_PORT:-4026}/v1/dev" VOICE_DRAFT_WAIT_SEC=5 \
    CHAT_API_BASE="http://127.0.0.1:${CLAUDE_MOCK_PORT:-4027}" ANTHROPIC_API_KEY= \
    exec node server.js > "$dir/server.log" 2>&1) &
  pid=$!
  for _ in $(seq 1 30); do
    curl -s -o /dev/null -w "%{http_code}" "$E2E_BASE/login" | grep -q 200 && break
    sleep 1
  done
  if [ "$seed" = "ui" ]; then
    UI_CHECK_BASE="$E2E_BASE" UI_CHECK_PASSWORD="$E2E_PASSWORD" UI_CHECK_TOKEN="$E2E_TOKEN" \
      node "$ROOT/scripts/ui-check/seed.mjs" > /dev/null
  else
    node "$ROOT/scripts/e2e/seed.mjs" > /dev/null 2>&1
  fi
  # 日本時間の0〜7時に流すと、AI の書いた物を朝まで預かる決まり(#1748)で、画面に出なくなる。
  # 20時〜23:45 に流すと、ホームのいちばん上に、今夜の順番が出る(#1759)。その組のほかは、どちらの決まりも外して流す
  off=""
  [ "$suites" != "nt1748" ] && off="$off night.off"
  [ "$suites" != "ev1759" ] && off="$off evening.off"
  (cd "$ROOT" && node -e 'const D = require("better-sqlite3"); const db = new D(process.env.E2E_DB); db.pragma("busy_timeout = 5000"); for (const k of process.argv.slice(1)) db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(k, "1")' $off)
  for t in $suites; do
    out="$(cd "$ROOT" && node "scripts/e2e/$t.mjs" 2>&1)"
    if echo "$out" | grep -q "^ALL PASS"; then
      echo "PASS $t"
    else
      echo "FAIL $t"
      echo "$out" | grep -E "^FAIL|Error|waiting for" | head -8 | sed 's/^/    /'
      FAILED=$((FAILED + 1))
    fi
  done
  kill "$pid" 2>/dev/null
  wait "$pid" 2>/dev/null
  for _ in $(seq 1 20); do
    curl -s -o /dev/null "$E2E_BASE/login" || break
    sleep 0.5
  done
  rm -rf "$dir"
  pid=""
  dir=""
done

if [ "$FAILED" -gt 0 ]; then
  echo "E2E: ${FAILED}本が失敗"
  exit 1
fi
echo "E2E: すべて成功"
