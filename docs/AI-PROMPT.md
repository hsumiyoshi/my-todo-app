# 他のAIセッションから my-todo につなぐ

どのプロジェクトのClaude Codeセッションからでもタスクを読み書きできるようにする手順と、
セッションに貼る運用プロンプト。

**セッションの種類で方法が変わる:**

| セッション | 方法 |
|---|---|
| クラウド(claude.ai/code のコンテナ) | **REST APIをcurlで直接叩く**(→ §A)。コンテナは毎回使い捨てなのでMCP登録は残らず、npm installも毎回必要になるため |
| ローカル(手元のマシンのClaude Code) | MCP登録(→ §B) |

## A. クラウドセッション用(推奨: REST直接)

### 一度だけ: 環境変数を設定

claude.ai/code の環境(Environment)設定で環境変数を追加する:

```
TODO_API_TOKEN=<本番のAPI_TOKEN>
```

これでその環境から起動する全セッションが `$TODO_API_TOKEN` を持つ。
(環境変数を使いたくない場合は、下のプロンプトのトークン部分に実値を貼ってもよい)

### セッションに貼る運用プロンプト

```
自作のタスク管理API(my-todo)と連携して。

接続情報:
- ベースURL: https://sumiyoshi-todo.fly.dev
- 認証: curl に -H "Authorization: Bearer $TODO_API_TOKEN" を付ける
- 名乗り: -H "X-Actor-Id: claude-code:<このセッションの短い識別名>" も毎回付ける

エンドポイント:
- 一覧: GET /api/tasks?view=today|inbox|due、検索は ?q=キーワード
- AI委任分: GET /api/tasks?assignee_type=ai&status=next
- 作成: POST /api/tasks に {"quick":"タイトル #タグ due:tomorrow"}(inboxに入る)
- 詳細+履歴: GET /api/tasks/:id
- 更新: PATCH /api/tasks/:id に {"status":"in_progress"} など
- 完了: PATCH /api/tasks/:id に {"status":"done","actualMin":<実績分>}
- 報告: POST /api/tasks/:id/comments に {"text":"..."}

この会話の間の運用:
1. まず AI委任分(assignee_type=ai&status=next)を確認して報告する
2. この会話で扱えるタスクに着手するときは status を in_progress にしてから作業する。
   タスクの acceptance(受け入れ条件)と links を読み、完了の定義に従う
3. 完了したら status=done + actualMin を送り、コメントで
   「何をしたか・受け入れ条件を満たした根拠」を報告する
4. 会話中に新しい宿題・TODO・フォローアップが生まれたら、その場で quick 記法で
   登録する。整理は後で人間がやるので inbox のままでよい
5. 迷ったら勝手に削除・archived にしない。判断が必要なことはコメントで質問を残し、
   私にも口頭で報告する
```

注意: 接続先環境のネットワークポリシーで sumiyoshi-todo.fly.dev への接続が
許可されている必要がある(許可制の環境ではドメインを許可リストに追加)。

## B. ローカルセッション用: ユーザースコープでMCPを登録

my-todo-app リポジトリ以外のセッションでも使えるよう、ユーザースコープで登録する
(ターミナルで実行。`<repo>` はこのリポジトリのローカルパス、トークンは環境変数から):

```bash
export TODO_API_TOKEN="<本番のAPI_TOKEN>"   # ~/.zshrc 等に追加済みならスキップ
claude mcp add --scope user my-todo \
  --env TODO_API_URL=https://sumiyoshi-todo.fly.dev \
  --env TODO_API_TOKEN="$TODO_API_TOKEN" \
  --env TODO_ACTOR_ID="claude-code:$USER" \
  -- node <repo>/mcp/server.mjs
```

前提: `<repo>` で `npm install` 済みであること。登録後、新しいセッションから
`my-todo` のツール(list_tasks / create_task / next_ai_tasks など)が使える。

MCP登録済みセッションでは §A のプロンプトの接続情報部分は不要で、運用5ルールだけ
貼ればよい(ツール名は list_tasks / create_task / update_task / complete_task /
add_comment / next_ai_tasks に読み替え)。

## C. 恒久化したい場合(毎回貼らない)

- **クラウド**: よく使うリポジトリの `CLAUDE.md` に §A のプロンプトを
  「## my-todo 連携」として追記する(トークンは環境変数のまま)
- **ローカル**: `~/.claude/CLAUDE.md`(全プロジェクト共通メモリ)に追記する

いずれも文頭を「my-todo(sumiyoshi-todo.fly.dev)に到達できる場合は〜」としておくと、
接続できない環境での誤動作を防げる。
