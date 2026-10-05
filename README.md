# my-todo-app

自分専用のタスク管理 Web アプリ。既存 TODO アプリの「アプリに使い方を合わせる」問題を解消するため、
自分の運用フローと AI エージェント連携を前提にスクラッチ開発している。

- 要件: [REQUIREMENTS.md](REQUIREMENTS.md)
- 設計: [docs/DESIGN.md](docs/DESIGN.md)
- 運用イメージ(ある1日と1週間): [docs/OPERATIONS.md](docs/OPERATIONS.md)
- 開発の進め方(テスト・CI・コミットの分け方): [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)

## セットアップ

```bash
npm install
cp .env.example .env.local   # APP_PASSWORD / API_TOKEN を設定
npm run dev                  # http://localhost:3000
```

`APP_PASSWORD` 未設定の場合は開発モードとして認証をスキップする。
データは `data/todo.db`(SQLite)に保存される。

## 見た目の確認(CSS を触ったら実行する)

空の DB で起動したサーバーに台帳を入れ、番兵チェックと画素比較を走らせる。
Chromium が要る(`CHROMIUM_PATH` で場所を指定できる)。

```bash
export UI_CHECK_BASE=http://127.0.0.1:3000 UI_CHECK_PASSWORD=<APP_PASSWORD> UI_CHECK_TOKEN=<API_TOKEN>
node scripts/ui-check/seed.mjs            # 台帳を投入(空のDBに1回だけ)
node scripts/ui-check/check.mjs --update  # 変更前: 基準画像を撮る
node scripts/ui-check/check.mjs           # 変更後: 番兵と画素比較
```

差分は `scripts/ui-check/out/*.diff.png` に赤で出る。台帳の日付は投入日からの相対なので、
画素比較は同じ日に変更の前後を比べる用途に限る。

## AI / API からの操作

```bash
# タスク追加(簡易記法対応)
curl -X POST http://localhost:3000/api/tasks \
  -H "Authorization: Bearer $API_TOKEN" \
  -H "X-Actor-Id: claude-code:session_xxx" \
  -H "Content-Type: application/json" \
  -d '{"quick": "設計レビュー #dev due:tomorrow"}'

# AI に委任済みで未着手のタスク一覧(autopilot 用)
curl "http://localhost:3000/api/tasks?assignee_type=ai&status=todo" \
  -H "Authorization: Bearer $API_TOKEN"
```

API 仕様の全体は [docs/DESIGN.md](docs/DESIGN.md) §4 を参照。

## MCP(Claude Code などから直接操作)

本番アプリ自体がリモートMCPエンドポイント `/api/mcp`(Streamable HTTP)を持つ。
どのマシンからでも1コマンドで接続できる(ローカルクローン不要):

```bash
claude mcp add --transport http --scope user my-todo \
  https://sumiyoshi-todo.fly.dev/api/mcp \
  --header "Authorization: Bearer <API_TOKEN>" \
  --header "X-Actor-Id: claude-code:<識別名>"
```

このリポジトリを開くセッションでは [`.mcp.json`](.mcp.json)(http型)が自動で効く
(トークンは環境変数 `TODO_API_TOKEN` で渡す)。環境別の詳細と運用プロンプトは
[docs/AI-PROMPT.md](docs/AI-PROMPT.md) を参照。

ツールは13種ある。セッションはまず `start_session` を呼び、返ってきた guide に従う。

- 状況把握: `start_session` / `next_ai_tasks` / `list_tasks` / `get_task` / `get_stats`
- 着手: `claim_task` / `get_briefing` / `update_task`
- 報告・相談: `add_comment` / `ask_human` / `complete_task`(report必須)
- 起票・削除: `create_task` / `delete_task`

すべての操作は `ai:<X-Actor-Id>` として履歴に記録される。
