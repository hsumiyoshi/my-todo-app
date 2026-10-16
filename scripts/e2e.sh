#!/bin/bash
# E2E テストを流す。ビルド済みの .next/standalone を、空のデータベースで起動してから scripts/e2e.mjs を動かす。
#   npm run build && bash scripts/e2e.sh
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${E2E_PORT:-4040}"
export E2E_BASE="http://127.0.0.1:${PORT}" E2E_PASSWORD="testpass" E2E_TOKEN="testtoken"
cp -r "$ROOT/.next/static" "$ROOT/.next/standalone/.next/" && cp -r "$ROOT/public" "$ROOT/.next/standalone/"
dir="$(mktemp -d)"
(cd "$ROOT/.next/standalone" && PORT="$PORT" HOSTNAME=127.0.0.1 DATABASE_PATH="$dir/e2e.db" TZ=Asia/Tokyo \
  APP_PASSWORD="$E2E_PASSWORD" RENSHU_API_TOKEN="$E2E_TOKEN" APP_URL="$E2E_BASE" exec node server.js >"$dir/server.log" 2>&1) &
pid=$!
for _ in $(seq 1 30); do curl -s -o /dev/null "$E2E_BASE/login" && break; sleep 1; done
node "$ROOT/scripts/e2e.mjs"
code=$?
kill "$pid" 2>/dev/null
wait "$pid" 2>/dev/null
[ "$code" -ne 0 ] && tail -20 "$dir/server.log"
rm -rf "$dir"
exit "$code"
