#!/bin/bash
# 本番(Fly の sumiyoshi-todo)へ反映し、反映後の確認まで行う。AIセッションの反映の手順を1本にまとめた物。
# .claude/settings.json で、この1本だけを確認なしで動かせるようにしてある。反映の許可は、人間に ask_human で聞く。
#
#   bash scripts/deploy-fly.sh v138              # 反映して、反映後の確認まで行う
#   bash scripts/deploy-fly.sh --check           # 反映後の確認だけ行う
#   bash scripts/deploy-fly.sh --rollback v137   # 前に出した版(Fly に残っている画像)へ戻し、確認まで行う
#
# 守り
# - main を origin/main に揃え、変更の無い作業ツリーからだけ反映する(マージ済みの物だけを出す)
# - 版は vNNN の形だけ受け付ける
# - fly deploy が失敗したら、そこで止めて失敗を返す。反映の後に、動いている版が vNNN かを Fly に聞いて確かめる(#906)。
#   前は失敗を飲み込み、前の版が動いたままでも確認が全部 OK になった。Fly の版の番号(fly releases)は、
#   鍵を入れた時などにも増えるので、こちらの vNNN とずれる。見るのは、動いている画像の名前(タグ)
# クラウドのセッション(/root/.ccr/ca-bundle.crt がある所)では、プロキシの証明書を入れた Dockerfile で組み立てる。
# docker が動いていなければ自分で起こし、終わったら止める
set -euo pipefail
cd "$(dirname "$0")/.."
APP=sumiyoshi-todo
# DEPLOY_BASE は試験だけが使う(確かめの先を手元の作り物に向ける)
BASE="${DEPLOY_BASE:-https://$APP.fly.dev}"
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

# 画像を出す。失敗したら、最後の20行を見せて止める
deploy_image() {
  local log
  log=$(mktemp)
  if ! "$FLY" deploy -a "$APP" --image "$1" >"$log" 2>&1; then
    echo "NG fly deploy が失敗しました(最後の20行):" >&2
    tail -20 "$log" >&2
    rm -f "$log"
    return 1
  fi
  grep -E "Visit|rror" "$log" | head -3 || true
  rm -f "$log"
}

# 動いているマシンの画像の名前(タグ)が、すべて $1 かを確かめる
verify_running() {
  local want=$1 tags
  tags=$("$FLY" status -a "$APP" --json 2>/dev/null | APP="$APP" node -e '
    let s = "";
    process.stdin.on("data", (d) => (s += d)).on("end", () => {
      let d = {};
      try { d = JSON.parse(s || "{}"); } catch {}
      const tags = (d.Machines || [])
        .filter((m) => m.state === "started" && (m.image_ref || {}).repository === process.env.APP)
        .map((m) => m.image_ref.tag || "?");
      console.log(tags.join(" "));
    });') || tags=""
  if [[ -z "$tags" ]]; then
    echo "NG 動いている版を Fly から読めませんでした" >&2
    return 1
  fi
  local t
  for t in $tags; do
    if [[ "$t" != "$want" ]]; then
      echo "NG 動いている版が $t です(期待 $want)。前の版のままかもしれません" >&2
      return 1
    fi
  done
  echo "OK 動いている版: $want"
}

if [[ "${1:-}" == "--check" ]]; then
  check
  exit $?
fi

if [[ "${1:-}" == "--rollback" ]]; then
  V=${2:-}
  if [[ ! "$V" =~ ^v[0-9]+$ ]]; then
    echo "使い方: bash scripts/deploy-fly.sh --rollback vNNN" >&2
    exit 2
  fi
  echo "前の版に戻す: $V"
  deploy_image "registry.fly.io/$APP:$V" || exit 1
  verify_running "$V" || exit 1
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
deploy_image "$IMAGE" || exit 1
verify_running "$V" || exit 1

check
