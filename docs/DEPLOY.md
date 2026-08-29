# デプロイ手順

Docker イメージ1つで動く構成(Next.js standalone + SQLite)。
データは `/data/todo.db` に置くので、**/data を永続ボリュームにすること**が唯一の必須要件。

検証済み: イメージのビルド、起動、認証、タスク作成、コンテナ再起動後のデータ永続化。

## 必要な環境変数

| 変数 | 用途 |
|---|---|
| `APP_PASSWORD` | UI ログイン用パスワード。**未設定だと認証なしで公開されるので実環境では必須** |
| `API_TOKEN` | AI / API クライアント用トークン。`openssl rand -hex 32` などで生成 |
| `DATABASE_PATH` | SQLite の場所。Docker イメージでは `/data/todo.db` を設定済み |

## 案1: Fly.io(推奨)

SQLite + 永続ボリュームがそのまま使え、アクセスがない間はマシンが自動停止するので
個人利用ならほぼ無料〜数百円/月。`fly.toml` は設定済み(東京リージョン `nrt`)。

```bash
# 初回
brew install flyctl        # または curl -L https://fly.io/install.sh | sh
fly auth login
fly launch --no-deploy     # 既存の fly.toml を使う。アプリ名は聞かれたら変更可
fly volumes create todo_data --region nrt --size 1
fly secrets set APP_PASSWORD='<パスワード>' API_TOKEN='<トークン>'
fly deploy

# 以降の更新
fly deploy
```

注意: ボリュームは1つ=マシン1台構成にすること(`fly scale count 1`)。
SQLite なので複数台に増やしてはいけない。

## 案2: 自宅サーバー / VPS(docker compose)

```bash
cp .env.example .env   # APP_PASSWORD / API_TOKEN を設定
docker compose up -d --build
```

`http://<ホスト>:3000` で起動する。外部公開する場合は Caddy / nginx などで
HTTPS を終端させること(クッキーが `secure` 属性で発行されるため HTTPS 必須)。

例(Caddy): `todo.example.com { reverse_proxy localhost:3000 }`

## 案3: その他の Docker が動く PaaS(Railway / Render など)

Dockerfile を自動検出させ、以下を設定する:
- 環境変数 `APP_PASSWORD` / `API_TOKEN`
- `/data` への永続ボリューム(これがないと再デプロイでデータが消える)

## デプロイ後の確認

```bash
BASE=https://<デプロイ先URL>
# 認証が効いているか(401 が返ること)
curl -s -o /dev/null -w "%{http_code}\n" $BASE/api/tasks
# API トークンで作成できるか
curl -X POST $BASE/api/tasks \
  -H "Authorization: Bearer $API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"quick":"デプロイ確認 due:today"}'
```

MCP サーバー(ローカルの Claude Code から接続)は `TODO_API_URL` を
デプロイ先 URL に向けるだけ(README 参照)。

## バックアップ

`GET /api/export`(要認証)で全データが JSON で取れる。cron で定期取得するか、
Fly.io なら `fly ssh sftp get /data/todo.db` でファイルごと取得できる。

## 通知(Web Push)とリマインダーの構成

プッシュ通知には VAPID 鍵が必要。未設定でもアプリは動く(通知機能だけ無効になる)。

```bash
npx web-push generate-vapid-keys   # 鍵ペアを生成
fly secrets set -a sumiyoshi-todo \
  VAPID_PUBLIC_KEY=<publicKey> \
  VAPID_PRIVATE_KEY=<privateKey> \
  VAPID_SUBJECT=mailto:<自分のメール>
```

リマインダージョブ(`GET /api/cron`、要 Bearer 認証)は
1. 予定日(scheduled_date)が来た Backlog タスクを Todo へ自動浮上(actor=system で記録)
2. 朝7時(JST)以降の最初の実行で、その日1回だけダイジェストをプッシュ通知
   (期限超過 / 今日期限 / 明日期限 / 今日浮上したタスク)

を行う。アプリ利用中も API アクセスに便乗して浮上処理は走るが、
アプリを開いていない時間帯のために毎時の定期実行を仕込む:

```bash
# 毎時 /api/cron を叩くだけの小さなスケジュールマシン(fly deploy では更新されない)
fly machine run curlimages/curl -a sumiyoshi-todo --schedule hourly --restart no \
  --name cron-reminder -- \
  curl -fsS -H "Authorization: Bearer <API_TOKEN>" https://sumiyoshi-todo.fly.dev/api/cron
```

iPhone でプッシュ通知を受けるには: Safari でサイトを開く → 共有 → ホーム画面に追加 →
追加したアイコンから起動 → ⏰パネルの「プッシュ通知を有効にする」(iOS 16.4 以降)。

## ディスパッチ(AI委任タスクの自動起動)

`assignee=ai` のタスクが `todo` になった瞬間、アプリは次のどちらかを行う:

1. **webhook**: 環境変数 `DISPATCH_WEBHOOK_URL` があればそこへPOST
   `{event:"ai_task_ready", task:{id,seq,title}, briefingPath:"/api/tasks/<id>/briefing"}`。
   `DISPATCH_WEBHOOK_SECRET` を設定すると `Authorization: Bearer <secret>` が付く。
   受け側の例: GitHub Actions の `repository_dispatch` を中継して
   `claude -p "my-todoのget_briefingで#nを読んで実行して"` を起動する
2. **プッシュ通知(フォールバック)**: webhook未設定なら「AI委任タスクが待機中」を
   スマホへプッシュ(タスクごとに1日1回まで)。タップ→タスクを開き、
   ブリーフィングをセッションに渡せば着手できる

```bash
fly secrets set -a sumiyoshi-todo DISPATCH_WEBHOOK_URL=https://... DISPATCH_WEBHOOK_SECRET=...
```

## 家族カレンダー連携(iCloud CalDAV・読み取り専用)

奥さんと共有しているiCloudカレンダーをホライズン・朝のダイジェスト・start_sessionに出す。
見えるのは**自分のApple IDに共有されているカレンダーだけ**(相手の個人カレンダーは見えない)。

```bash
# 1. https://account.apple.com → サインインとセキュリティ → App用パスワード を発行
# 2. シークレット設定(メインのApple IDパスワードは絶対に使わない)
fly secrets set -a sumiyoshi-todo \
  APPLE_ID=<Apple IDのメール> \
  APPLE_APP_PASSWORD=<App用パスワード> \
  FAMILY_CAL_NAMES="ファミリー"   # 省略すると見える全カレンダーが対象

# 3. 見えているカレンダー名の確認
curl -s https://sumiyoshi-todo.fly.dev/api/family -H "Authorization: Bearer $API_TOKEN" \
  | python3 -c "import json,sys; print(json.load(sys.stdin)['calendars'])"
```

App用パスワードはいつでも appleid.apple.com から失効できる。
