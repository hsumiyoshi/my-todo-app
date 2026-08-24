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
