# my-todo-app 詳細設計

- ステータス: v0.2(フェーズ1 MVP + フェーズ2 実装済み)
- 前提: [REQUIREMENTS.md](../REQUIREMENTS.md) v0.2

## 1. 技術スタック(MVP確定)

| 層 | 採用 | 理由 |
|---|---|---|
| フレームワーク | Next.js (App Router) + TypeScript | フロント/API を1プロセスで完結。個人規模に十分 |
| DB | SQLite(better-sqlite3) | 運用コストゼロで開始。バックアップは Litestream 等で後付け可。Postgres への移行パスは ORM で確保 |
| ORM | Drizzle ORM | スキーマ駆動・軽量。SQLite→Postgres の移行が容易 |
| スタイル | グローバル CSS(フレームワークなし) | MVP は依存最小で |

未決だったホスティングは「まずローカル/自宅サーバーで運用開始し、外部ホスティングは別途判断」とする(SQLite 採用はこの判断と整合)。

## 2. 認証(MVP確定)

- **UI(人間)**: 環境変数 `APP_PASSWORD` との照合でログイン → HTTPOnly クッキーにセッショントークンを発行
- **API(AI)**: 環境変数 `API_TOKEN` を `Authorization: Bearer <token>` で送る
- AI クライアントは `X-Actor-Id` ヘッダーでセッション識別子(例: `claude-code:session_xxx`)を名乗る。未指定の Bearer アクセスは `ai:unknown`、クッキーアクセスは `human` として記録

## 3. データモデル

### tasks
| カラム | 型 | 説明 |
|---|---|---|
| id | TEXT (uuid) | 主キー |
| title | TEXT NOT NULL | 唯一の必須項目 |
| description | TEXT | Markdown 可 |
| status | TEXT | `inbox` / `backlog` / `todo` / `doing` / `done` / `waiting`(判断待ち) / `waiting_ext`(他者待ち) / `archived`。デフォルト `inbox`(旧体系 next/in_progress/someday は起動時に todo/doing/backlog へ自動移行) |
| due_date | TEXT (ISO date) | 締切(外部との約束。ホームの「期限超過」はこれだけで判定) |
| scheduled_date | TEXT (ISO date) | 実行予定日=やる日(ホームの軸。Backlogでは浮上日) |
| time_block_start / time_block_end | TEXT (ISO datetime) | タイムブロッキング用(フェーズ2で UI 化。カラムは先行定義) |
| estimate_min / actual_min | INTEGER | 見積り/実績(分) |
| project | TEXT | プロジェクト名(MVP はテーブル分離せず文字列) |
| tags | TEXT (JSON array) | タグ。GTD コンテキストも `@home` 形式のタグで表現 |
| priority | INTEGER | P0(緊急)〜P3(低)、NULL=未設定 |
| parent_id | TEXT | サブタスクの親 |
| acceptance | TEXT | 受け入れ条件(AI 委任タスクの完了定義) |
| links | TEXT (JSON array) | 関連 URL |
| assignee_type | TEXT | `human`(default) / `ai` |
| waiting_for | TEXT | status=waiting のとき何を待っているか |
| sort_order | REAL | ビュー内手動並び替え用 |
| created_by / updated_by | TEXT | actor 識別子 |
| created_at / updated_at / completed_at | TEXT (ISO datetime) | |
| recur | TEXT | 繰り返し(`day` / `weekday` / `week` / `month` / `3d` / `2w` / `1m`)。完了すると次回分を作る |
| recur_from | TEXT | 繰り返しで作られたタスクの元タスクID(二重生成の防止) |

### activity_log
| カラム | 型 | 説明 |
|---|---|---|
| id | INTEGER AUTOINCREMENT | |
| task_id | TEXT | 対象タスク |
| actor | TEXT | `human` / `ai:<session-id>` |
| action | TEXT | `create` / `update` / `status_change` / `delete` / `comment` |
| detail | TEXT (JSON) | 変更差分やコメント本文 |
| created_at | TEXT | |

## 4. REST API 仕様

ベースパス `/api`。認証は §2。エラーは `{ "error": "message" }` + 適切な HTTP ステータス。

| メソッド/パス | 説明 |
|---|---|
| `GET /api/tasks` | 一覧。クエリ: `status`(カンマ区切り可) / `view=today\|inbox\|due` / `tag` / `project` / `assignee_type` / `q`(タイトル・説明の部分一致) |
| `POST /api/tasks` | 作成。必須は `title` のみ。デフォルト `status=inbox` |
| `GET /api/tasks/:id` | 詳細(activity 含む) |
| `PATCH /api/tasks/:id` | 部分更新。`status=done` にすると `completed_at` を自動設定 |
| `DELETE /api/tasks/:id` | 削除(activity_log は残す) |
| `POST /api/tasks/:id/comments` | コメント追加(activity_log に `comment` として記録) |
| `GET /api/export` | 全データ JSON エクスポート |
| `GET /api/stats` | 統計(KPI・日別完了数・見積vs実績・タグ別・ステータス内訳) |

### view クエリの定義(UI と AI で同一ロジックを共有)
- `today`: `scheduled_date <= 今日` または `due_date <= 今日` のうち未完了(done/archived 以外)
- `inbox`: `status = inbox`
- `due`: `due_date IS NOT NULL` かつ未完了、`due_date` 昇順
- `timeline`(+`date=YYYY-MM-DD`、省略時は今日): 対象日にタイムブロック配置済みのタスク +
  配置候補(その日にやる予定/期限の未完了タスク)。クライアントは `time_block_start` の有無で2群に分ける

### autopilot 向け定型クエリ
- `GET /api/tasks?assignee_type=ai&status=next` — 「AI に委任済みで未着手」の取得

## 5. 画面構成(MVP)

```
/login    パスワード入力
/today    今日ビュー(デフォルト)
/inbox    インボックス + 整理操作
/due      期限順ビュー
/timeline タイムライン(タイムブロッキング)
/stats    統計ダッシュボード
/tasks/:id タスク詳細・編集(履歴表示含む)
```

### タイムライン(フェーズ2)
- 6:00〜24:00 を30分刻みの縦タイムラインで表示。日送りナビ付き(デフォルト今日)
- 左に「未配置」リスト(その日にやる予定/期限があり、まだ時間を確保していないタスク)
- 未配置タスクをドラッグ&ドロップで配置(30分スナップ)。所要時間は見積り(なければ60分)
- 配置済みブロックもドラッグで移動可、× で解除。重なりはレーン分割で並べる

### 統計ダッシュボード(フェーズ2)
- KPI: 直近7日の完了(前週比)/ オープンタスク数 / インボックス滞留(件数・平均日数)/ AI処理比率(30日)
- 完了数の推移(28日、人間/AI の積み上げバー。表表示への切り替え付き)
- 見積り vs 実績の散布図(基準線 = 見積りどおり)
- タグ別完了(30日)とオープンタスクのステータス内訳
- 完了の集計は activity_log の status_change(→done)をタスクごとに最後の1件へ集約して数える
  (完了→戻す→再完了は最後のみ。操作主体の human / ai:* で人間・AIを判別)

### MCP サーバー(フェーズ2)
- **リモートMCP(推奨)**: アプリ自体が `/api/mcp`(Streamable HTTP)を提供。
  Bearer + `X-Actor-Id` ヘッダーで認証・名乗り。どこからでも URL だけで接続できる。
  実装は `app/api/mcp/route.ts`(mcp-handler、lib/ を直接呼ぶ)
- **stdio版**: `mcp/server.mjs`(REST APIの薄いラッパー)。`npm run mcp` で起動。
  環境変数: `TODO_API_URL` / `TODO_API_TOKEN` / `TODO_ACTOR_ID`
- ツール(両方式共通): `list_tasks` `create_task`(quick簡易記法対応)`get_task`
  `update_task` `complete_task`(実績分の記録可)`add_comment` `delete_task`
  `next_ai_tasks`(autopilot用)`get_stats`

- 全ビュー共通: 上部にクイック入力欄(`n` キーでフォーカス)。タイトルのみで Enter → inbox に保存
- クイック入力の簡易記法(MVP はこの3つのみ、決定的パース):
  - `#タグ` → tags に追加
  - `due:2026-09-01` / `due:today` / `due:tomorrow` → due_date
  - `sched:today` など同形式 → scheduled_date
  - `every:week` など → recur(繰り返し)
- インボックス整理: 各タスクに [次にやる] [今日やる] [いつか] [待ち] [削除] ボタン。キーボード操作はフェーズ2
- タスク行: チェックボックスで完了。クリックで詳細へ

## 6. ディレクトリ構成

```
app/
  layout.tsx  globals.css
  login/page.tsx
  today/page.tsx  inbox/page.tsx  due/page.tsx
  tasks/[id]/page.tsx
  api/
    login/route.ts
    tasks/route.ts
    tasks/[id]/route.ts
    tasks/[id]/comments/route.ts
    export/route.ts
lib/
  db.ts       # Drizzle + better-sqlite3 初期化
  schema.ts   # テーブル定義
  auth.ts     # クッキー/Bearer 検証、actor 解決
  tasks.ts    # ビュークエリ・更新ロジック(UI/API 共有)
  quickparse.ts # クイック入力記法パーサ
docs/DESIGN.md
REQUIREMENTS.md
```

## 7. フェーズ3 に持ち越すもの

- インボックス整理のキーボード操作、手動並び替え UI(sort_order は定義済み)
- 繰り返しタスク、週次レビュー支援
- カレンダー連携(タイムブロックの Google Calendar 同期)
- 通知・リマインド
- autopilot 高度化(タスク委任の運用ルール、実行結果の自動反映)
