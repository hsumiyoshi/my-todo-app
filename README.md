# my-todo-app

自分専用のタスク管理 Web アプリ。既存 TODO アプリの「アプリに使い方を合わせる」問題を解消するため、
自分の運用フローと AI エージェント連携を前提にスクラッチ開発している。

- 要件: [REQUIREMENTS.md](REQUIREMENTS.md)
- 設計: [docs/DESIGN.md](docs/DESIGN.md)

## セットアップ

```bash
npm install
cp .env.example .env.local   # APP_PASSWORD / API_TOKEN を設定
npm run dev                  # http://localhost:3000
```

`APP_PASSWORD` 未設定の場合は開発モードとして認証をスキップする。
データは `data/todo.db`(SQLite)に保存される。

## AI / API からの操作

```bash
# タスク追加(簡易記法対応)
curl -X POST http://localhost:3000/api/tasks \
  -H "Authorization: Bearer $API_TOKEN" \
  -H "X-Actor-Id: claude-code:session_xxx" \
  -H "Content-Type: application/json" \
  -d '{"quick": "設計レビュー #dev due:tomorrow"}'

# AI に委任済みで未着手のタスク一覧(autopilot 用)
curl "http://localhost:3000/api/tasks?assignee_type=ai&status=next" \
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
[docs/AI-PROMPT.md](docs/AI-PROMPT.md) を参照。stdio版 `mcp/server.mjs` も
ローカル開発用に残してある。

ツール: `list_tasks` / `create_task` / `get_task` / `update_task` / `complete_task` /
`add_comment` / `next_ai_tasks`(AI委任済み未着手の取得)/ `get_stats`。
すべての操作は `ai:<TODO_ACTOR_ID>` として履歴に記録される。
