# 他のAIセッションから my-todo につなぐ

どのプロジェクトのClaude Codeセッションからでもタスクを読み書きできるようにする手順と、
セッションに貼る運用プロンプト。

## 1. 一度だけ: ユーザースコープでMCPを登録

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

## 2. セッションに貼る運用プロンプト

```
このマシンには my-todo MCPサーバー(自作タスク管理・本番: sumiyoshi-todo.fly.dev)が
接続されている。この会話の間、次の運用でタスク管理と連携して:

1. まず next_ai_tasks で、AIに委任済みのタスクがあるか確認して報告する
2. そのうちこの会話で扱えるタスクに着手する場合は、update_task で status を
   in_progress にしてから作業する。タスクの acceptance(受け入れ条件)と links を
   読み、完了の定義に従う
3. 完了したら complete_task(actualMin に実際にかかった分数)を呼び、
   add_comment で「何をしたか・受け入れ条件を満たした根拠」を報告する
4. この会話の中で新しい宿題・TODO・フォローアップが発生したら、その場で
   create_task の quick 記法で登録する(例: "◯◯のバグ調査 #dev due:tomorrow")。
   整理は後で人間がやるので inbox のままでよい
5. 迷ったら勝手に削除・archived にしない。判断が必要なことは add_comment で
   質問を残し、私にも口頭で報告する
```

## 3. 恒久化したい場合(毎回貼らない)

上記プロンプトの内容を `~/.claude/CLAUDE.md`(全プロジェクト共通のメモリ)に
「## my-todo 連携」として追記すると、どのセッションでも自動で適用される。
その場合は文頭を「my-todo MCPが接続されている場合は〜」に変えておくと、
未接続マシンでの誤動作を防げる。
