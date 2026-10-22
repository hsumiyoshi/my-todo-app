#!/bin/bash
# 本番(Fly の sumiyoshi-todo)へ反映し、反映後の確認まで行う。AIセッションの反映の手順を1本にまとめた物。
# .claude/settings.json で、この1本だけを確認なしで動かせるようにしてある。反映の許可は、人間に ask_human で聞く。
#
#   bash scripts/deploy-fly.sh v138     # 反映して、反映後の確認まで行う
#   bash scripts/deploy-fly.sh --check  # 反映後の確認だけ行う
#
# 守り
# - main を origin/main に揃え、変更の無い作業ツリーからだけ反映する(マージ済みの物だけを出す)
# - 版は vNNN の形だけ受け付ける
# クラウドのセッション(/root/.ccr/ca-bundle.crt がある所)では、プロキシの証明書を入れた Dockerfile で組み立てる。
# docker が動いていなければ自分で起こし、終わったら止める
set -euo pipefail
cd "$(dirname "$0")/.."
APP=sumiyoshi-todo
BASE="https://$APP.fly.dev"
FLY=$(command -v fly || command -v flyctl || echo "$HOME/.fly/bin/fly")
CA=/root/.ccr/ca-bundle.crt

# 反映後の確認。ログイン画面だけ開き、ほかはログインへ回り、API は鍵が無いと断る
check() {
  local fail=0
  expect() {
    local want=$1 method=$2 path=$3 to=${4:-} got
    got=$(curl -s -o /dev/null -X "$method" -w '%{http_code} %{redirect_url}' "$BASE$path")
    if [[ "${got%% *}" != "$want" || ( -n "$to" && "$got" != *"$to" ) ]]; then
      echo "NG $method $path: $got (期待 $want${to:+ → $to})"
      fail=1
    else
      echo "OK $method $path: $got"
    fi
  }
  # 反映の直後はマシンが入れ替わる途中のことがある。ログイン画面が開くまで待つ
  for _ in $(seq 1 20); do
    [[ $(curl -s -o /dev/null -w '%{http_code}' "$BASE/login") == 200 ]] && break
    sleep 3
  done
  expect 200 GET /login
  expect 307 GET / /login
  expect 307 GET /capture /login
  expect 307 GET /review /ai
  expect 404 GET /__deploy_check_missing
  expect 401 POST /api/capture
  expect 401 GET /api/export
  expect 401 GET /api/backup
  expect 403 GET /api/tokens
  # 使っていない画像変換の入口は閉じてある(#329)
  expect 404 GET "/_next/image?url=%2Ficons%2Ficon-192.png&w=64&q=75"
  # 安全のためのヘッダー(#329)。部品の名前は出さない
  local h
  h=$(curl -sI "$BASE/login")
  for want in "content-security-policy: frame-ancestors 'none'" "strict-transport-security:" "x-content-type-options: nosniff"; do
    if grep -qi "^$want" <<<"$h"; then echo "OK header $want"; else echo "NG header $want が無い"; fail=1; fi
  done
  if grep -qi "^x-powered-by:" <<<"$h"; then echo "NG header x-powered-by が出ている"; fail=1; else echo "OK header x-powered-by が出ていない"; fi
  return $fail
}

if [[ "${1:-}" == "--check" ]]; then
  check
  exit $?
fi

V=${1:-}
if [[ ! "$V" =~ ^v[0-9]+$ ]]; then
  echo "使い方: bash scripts/deploy-fly.sh vNNN(または --check)" >&2
  exit 2
fi

git fetch -q origin main
git checkout -q -B main origin/main
if [[ -n "$(git status --porcelain)" ]]; then
  echo "作業ツリーに変更があります。マージ済みの main だけを反映します" >&2
  git status --short >&2
  exit 1
fi
echo "反映する版: $V($(git log --oneline -1))"

started_docker=""
cleanup() {
  rm -f Dockerfile.sandbox ca-tmp.crt
  if [[ -n "$started_docker" ]]; then
    kill "$started_docker" 2>/dev/null || true
  fi
}
trap cleanup EXIT

if ! docker info >/dev/null 2>&1; then
  dockerd >"$(mktemp)" 2>&1 &
  started_docker=$!
  for _ in $(seq 1 30); do docker info >/dev/null 2>&1 && break; sleep 1; done
fi
"$FLY" auth docker >/dev/null

DOCKERFILE=Dockerfile
if [[ -f "$CA" ]]; then
  # クラウドのセッションは、外への通信がプロキシを通る。証明書を入れ、Docker Hub の代わりに mirror.gcr.io を使う
  cp "$CA" ca-tmp.crt
  B=mirror.gcr.io/library/node@sha256:d649c27dae7ba0137b3cef5dd75baa422c08dc3d9e3fc0c23dfb172dc3cc6436
  sed -e "s#^FROM node:22-slim AS builder#FROM $B AS builder\nCOPY ca-tmp.crt /usr/local/share/ca-certificates/proxy.crt\nENV NODE_EXTRA_CA_CERTS=/usr/local/share/ca-certificates/proxy.crt\nENV SSL_CERT_FILE=/usr/local/share/ca-certificates/proxy.crt#" \
    -e "s#^FROM node:22-slim AS runner#FROM $B AS runner#" Dockerfile >Dockerfile.sandbox
  DOCKERFILE=Dockerfile.sandbox
fi

IMAGE="registry.fly.io/$APP:$V"
docker build --network=host -f "$DOCKERFILE" -t "$IMAGE" . 2>&1 | tail -1
docker push "$IMAGE" 2>&1 | tail -1
"$FLY" deploy -a "$APP" --image "$IMAGE" 2>&1 | grep -E "Visit|rror" | head -3 || true
"$FLY" releases -a "$APP" 2>/dev/null | sed -n 2p

check
