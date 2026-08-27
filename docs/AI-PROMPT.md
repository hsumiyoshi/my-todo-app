# AIセッションから my-todo につなぐ

本番アプリ自体がリモートMCPエンドポイント(`https://sumiyoshi-todo.fly.dev/api/mcp`)を
持っているため、**どのマシン・どのセッションからも URL + トークンだけで接続できる**。
ローカルへのクローンや npm install は不要。

## A. 接続方法(環境別)

### Claude Code(CLI / Desktop の Code タブ)— 1コマンドで恒久登録

```bash
claude mcp add --transport http --scope user my-todo \
  https://sumiyoshi-todo.fly.dev/api/mcp \
  --header "Authorization: Bearer <本番のAPI_TOKEN>" \
  --header "X-Actor-Id: claude-code:<好きな識別名>"
```

`--scope user` なので全プロジェクトのセッションで使える。登録後、新しいセッションで
`my-todo` のツール(list_tasks / create_task / next_ai_tasks など9種)が有効になる。

### my-todo-app リポジトリを開くセッション

リポジトリの `.mcp.json`(http型)が自動で効く。トークンは環境変数
`TODO_API_TOKEN` から展開されるので、以下のいずれかで渡す:
- ローカル/Desktop: `~/.claude/settings.json` の `"env": {"TODO_API_TOKEN": "..."}`
- クラウド(claude.ai/code): 環境(Environment)設定の環境変数

### MCPが設定できない環境 — REST APIをcurlで直接

MCP登録の権限や手段がないセッションでは、下の運用プロンプトに接続情報を足して貼る:

```
接続情報:
- ベースURL: https://sumiyoshi-todo.fly.dev
- 認証: curl に -H "Authorization: Bearer $TODO_API_TOKEN"
- 名乗り: -H "X-Actor-Id: claude-code:<識別名>" も毎回付ける
- 一覧: GET /api/tasks?view=today|inbox|due、AI委任分: ?assignee_type=ai&status=next
- 作成: POST /api/tasks {"quick":"タイトル #タグ due:tomorrow"}
- 更新: PATCH /api/tasks/:id {"status":"in_progress"} / 完了: {"status":"done","actualMin":30}
- 報告: POST /api/tasks/:id/comments {"text":"..."}
```

## B. セッションに貼る運用プロンプト(共通)

```
my-todo(自作タスク管理)と連携して。この会話の間、次の運用で:

1. まず AIに委任済みのタスク(next_ai_tasks)を確認して報告する
2. この会話で扱えるタスクに着手するときは status を doing にしてから作業する。
   タスクの acceptance(受け入れ条件)と links を読み、完了の定義に従う
3. 完了したら complete_task(actualMin に実績分)+ コメントで
   「何をしたか・受け入れ条件を満たした根拠」を報告する
4. 会話中に新しい宿題・TODO・フォローアップが生まれたら、その場で quick 記法で
   登録する(例: "◯◯のバグ調査 #dev due:tomorrow")。整理は後で人間がやるので
   inbox のままでよい
5. 迷ったら勝手に削除・archived にしない。判断が必要なことはコメントで質問を残し、
   私にも口頭で報告する
6. 「やると決めたが着手は先」のタスクは status=backlog + scheduled_date(sched:記法)で
   登録する。予定日が来るとシステムが自動で Todo へ浮上させる(reminderステータスは無い)
```

## C. 恒久化(毎回貼らない)

- MCP登録済みの環境: `~/.claude/CLAUDE.md`(全プロジェクト共通)や各リポジトリの
  `CLAUDE.md` に §B を「## my-todo 連携」として追記
- 文頭を「my-todo のツールが使える場合は〜」としておくと、未接続環境での誤動作を防げる

## 補足

- stdio版 `mcp/server.mjs` も残してある(オフライン開発や localhost 向け。
  `TODO_API_URL` で接続先を切り替え)
- すべての操作は `ai:<X-Actor-Id>` として履歴に記録され、統計の「AI処理比率」に反映される
