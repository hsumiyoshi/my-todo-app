# my-todo-app 詳細設計

- ステータス: v0.3(2026-10 時点の実装に合わせて §3〜§7 を改訂)
- 変更の経緯: [ROADMAP.md](ROADMAP.md)
- 運用の流れ: [OPERATIONS.md](OPERATIONS.md)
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

主要カラムを用途別に示す。定義の正は `lib/schema.ts` とする。

| 用途 | カラム | 説明 |
|---|---|---|
| 識別 | id / seq | uuid と、画面に出す連番(`#12`) |
| 内容 | title / description / acceptance / links | title だけ必須。acceptance は受け入れ条件(任意) |
| 置き場 | status | `inbox` / `backlog` / `todo` / `doing` / `waiting`(判断待ち) / `waiting_ext`(他者待ち) / `done` / `archived` |
| 日付 | due_date / scheduled_date | 締切と、やる日(Backlog では浮上日) |
| 時間 | time_block_start / time_block_end / estimate_min / actual_min | タイムライン配置と見積・実績(分) |
| 分類 | tags / priority / parent_id / project | project は UI から外した(列は互換のため残す) |
| 担当 | assignee_type / assignee_id / waiting_for | `human` か `ai`。assignee_id が NULL なら共有プール |
| AI作業 | claimed_by / claimed_at | 作業占有。24時間で自動失効する |
| 完了・検収 | completed_at / completed_by / reviewed_at / reviewed_by | reviewed_by は `human` か `policy:auto` |
| 繰り返し | recur / recur_from | 完了で次回分を作る。recur_from は二重生成の防止用 |
| 監査 | created_by / updated_by / created_at / updated_at / sort_order | actor は `human` / `ai:<id>` / `system` |

### そのほかのテーブル

| テーブル | 役割 |
|---|---|
| activity_log | 状態遷移・更新差分・コメント・検収の記録。`action` は `create` / `update` / `status_change` / `comment` / `review` / `delete` |
| questions | AIから人間への質問(ask_human)。回答か取り下げで閉じる |
| push_subscriptions | Web Push の購読(ブラウザごとに1行) |
| notification_log | 同じ通知を1日に何度も送らないための台帳 |

### 日付の扱い

- **やる日** = scheduled_date と due_date の早い方。ホームはこの軸で並べる
- **締切超過** = due_date が今日より前。scheduled_date だけでは超過にしない
- **浮上** = Backlog で scheduled_date が来たら Todo へ自動で上げる(actor=system)

## 4. REST API

ベースパス `/api`。認証は §2 のとおり。エラーは `{ "error": "message" }` と HTTP ステータスで返す。

| 分類 | メソッド/パス | 説明 |
|---|---|---|
| タスク | `GET /api/tasks` | 一覧。クエリは後述 |
| | `POST /api/tasks` | 作成。`quick`(簡易記法)か `title` を渡す |
| | `GET` / `PATCH` / `DELETE /api/tasks/:id` | 詳細・部分更新・削除。AIの `status=done` は `report` 必須 |
| | `POST /api/tasks/:id/comments` | コメント追加 |
| | `POST /api/tasks/:id/claim` | AIの作業占有(二重着手防止) |
| | `GET /api/tasks/:id/briefing` | AI向けの作業指示書(Markdown) |
| 質問 | `GET /api/questions` / `POST /api/questions/:id/answer` | 未回答の質問一覧と回答 |
| 検収 | `GET /api/review` / `POST /api/review/:id` | 検収待ちと直近の自動承認。`approve` / `reject` / `undo` |
| 集計 | `GET /api/counts` / `/api/stats` / `/api/radar` / `/api/reminders` / `/api/activity` / `/api/tags` | サイドバー件数・統計・停滞レーダー(停滞とAI待ちの件数)・期限・履歴・タグ |
| 運用 | `GET /api/cron` / `/api/export` / `/api/push/*` / `/api/login` | 定期ジョブ・全件エクスポート・通知購読・ログイン |
| AI | `/api/mcp` | リモートMCP(§7) |

### GET /api/tasks のクエリ

| クエリ | 意味 |
|---|---|
| `view=horizon` | ホームと同じ母集合(未完了すべて) |
| `view=today` | やる日か締切が今日以前の未完了。Inbox は含めない |
| `view=inbox` / `view=due` | Inbox / 締切のある未完了を締切順 |
| `view=timeline&date=YYYY-MM-DD` | その日の配置済みブロックと配置候補 |
| `status`(カンマ区切り) / `tag` / `assignee_type` | 絞り込み |
| `q` | `#12` や `12` は連番一致。それ以外はタイトル・説明・コメント本文の部分一致 |

AI委任で着手可能なタスクは `?assignee_type=ai&status=todo` で取れる。

## 5. 画面構成

| パス | 画面 | 要点 |
|---|---|---|
| `/` | ホーム | 先頭に「要対応」(質問・検収・Inbox の件数)。その下をやる日の軸で「締切超過・今日・明日・いつでも・今週・来週・それ以降・待ち」に分ける。各グループでAI担当は末尾。停滞レーダーは1行の要約 |
| `/inbox` ほか `/[status]` | ステータス別リスト | Inbox・Backlog・Todo など |
| `/process` | Inbox 整理 | 1件ずつ7択で振り分ける(今日やる / いつでも / Backlog / AIへ / 他者待ち / 済んだ / Archive) |
| `/weekly` | 週次レビュー | 5ステップ。締切超過と放置を片付ける |
| `/review` | 検収 | AI完了の承認・差し戻し。直近の自動承認も差し戻せる |
| `/timeline` | タイムライン | 30分刻みでタイムブロックを置く |
| `/stats` | 統計 | 完了推移・AI処理比率・検収の所要時間など |
| `/tags/[tag]` / `/tasks/[id]` | タグ別 / タスク詳細 | 詳細は一覧からはモーダルで開く |

### 共通の操作

- **追加**: デスクトップは上部の入力欄、モバイルは右下の ＋ から下端のモーダル。置き場を選べる
- **完了**: 行頭の丸をタップで即完了し、トーストから取り消せる。モバイルは長押しでステータスと予定日のシート
- **🔔要対応**: AIからの質問と更新履歴。バッジは未回答の質問の件数だけ。モバイルでは画面下に開く
- **予定を動かす**: 今日/明日/+1w で過ぎた締切もやる日に揃える。取り消しの猶予が過ぎてから 📅 の記録を残す

### クイック入力の記法

| 記法 | 意味 |
|---|---|
| `#タグ` | タグ |
| `due:today` / `due:tomorrow` / `due:YYYY-MM-DD` | 締切 |
| `sched:`(同じ形式) | やる日 |
| `every:day` / `weekday` / `week` / `month` / `3d` / `2w` / `1m` | 繰り返し |
| `@ai` | AIに委任 |
| `p0`〜`p3` | 優先度 |
| ` ac:` 以降 | 受け入れ条件 |

置き場は追加UIでの選択を優先する。未選択なら `@ai` か日付付きは Todo、それ以外は Inbox に入る。

## 6. AIワークオーダーの不変条件

人間とAIセッションが同じ台帳を使うため、次の条件をサーバー側で強制する。
状態遷移の副作用は `lib/transitions.ts`、AIからの見え方は `lib/aiView.ts` の1か所で決め、
`tests/` のユニットテストで固定している(人間・AI・自動の3種の操作者を総当たりで確かめる)。

| 条件 | 理由 |
|---|---|
| AIの完了には report が要る。AIは完了・Archive の状態で起票できず、Archive へも移せない。取り消しで完了に戻すこともできない | 人間が検収の材料を持てるようにする。報告も検収も無い片付けを作らない |
| 判断待ちには質問(ask_human)でだけ入る。手の移動・起票は拒否する | 質問ゼロの判断待ちは、AI委任なら誰の欄にも出なくなる |
| 未回答の質問を残したまま AI は完了できない | 🔔に答えようのない質問を残さない |
| 判断待ちを抜けたら、誰が動かしても未回答の質問を取り下げ、待ち相手の「質問: …」を消す | 人間の手動変更・AIの取り下げ・完了の取り消しのどの経路でも同じにする |
| 他者待ち・Backlog・Inbox で質問したら、回答後は質問前の置き場(と待ち相手)に戻す。Todo・作業中からの質問は Todo で再開する | 待っている相手や先送りを質問で消さない |
| 手で他者待ちへ戻した時・完了を取り消した時は、今回の質問(未回答)の前の待ち相手を戻す | 前のサイクルの相手を戻さない |
| 完了 ⇄ Archive の移動では、完了と検収の記録・次回分を残す。消すのは完了・Archive から他の状態へ戻した時だけ | 片付けただけの物を「やり直し」と同じに扱わない |
| 検収は人間だけが行う。未検収のAIの完了は、Archive に片付けても検収に残る | AIの自己承認を防ぐ。片付けで検収を飛ばせないようにする |
| 繰り返し+受け入れ条件ありの AI 完了は自動承認する | 日課で検収キューを埋めない。差し戻し後のやり直しは人間が見る |
| 繰り返しの差し戻しは、開いている次回分(完了・Archive 以外)へ引き継ぐ | 同じ日課を2本開かない。引き継いだ判断は取り消せない |
| 繰り返しの次回分の締切は、予定日と同じ単位数だけ進める | 毎月の 10/31 が 12/1 にずれるのを防ぐ |
| 毎月の繰り返しは月末で丸め、月末日は毎月末日として扱う | 1/31 が 3/3 にずれるのを防ぐ |
| 他セッションの作業占有中は AI の書き込み(更新・削除・コメント)を拒否する | 二重着手を防ぐ |
| タスクの入力の型と範囲は lib で1か所で確かめる(REST・MCP・画面で同じ) | 型の違う値で 500 になったり、並びが壊れたりしないように |
| AI が doing を宣言すると、その場で作業占有する(既に作業中でも、起票時でも同じ)。占有者自身の更新・コメントで占有は延びる | claim_task を呼び忘れても見え、作業中のセッションから仕事を取り上げない |
| AI担当の作業中が24時間触られなければ Todo に戻し、共有プールへ入れる | 途中で落ちたセッションの仕事・人間が作業中にしたAI委任を、次のセッションが拾えるようにする |
| AIが人間担当を占有したまま24時間止まったら、占有だけ外す | 人間の物の状態と担当は変えない |
| 担当AIを名指ししたまま24時間未着手なら共有プールへ戻す。24時間は更新日時と予定日の0時の遅い方から数え、先送り中(予定日が未来)は戻さない | 名指しされたセッションが来ないと永久に止まるため。先送りした当日に外さない |
| 自動の戻しは updateTask を通し、外した担当と占有者を `release` の記録に残す。名指しの日課の次回分は、戻す前の名指しを引き継ぐ | 1回止まっただけで以後ずっと共有プールに落ちるのを防ぐ |
| タスク番号は再利用しない | 会話やコメントの「#12」が別のタスクを指すのを防ぐ |
| 差し戻しの再対応は AI担当の Todo/Doing だけに出し、先送り中(予定日が未来)は出さない | 人間が引き取った物・寝かせた物にAIが手を出さない |
| AIの開始情報では、1つのタスクを1つの欄にだけ出す。作業中・差し戻し中に人間が書いた指示と回答は、その欄の項目に添える | 同じタスクを二度完了しようとするのを防ぐ。欄を1つにしても人間の指示を落とさない |
| 他のセッションが占有中の物・他のAIの名指し・先送り中の物は、AIの開始情報に出さない | 出してはいけない物が出ると、二重着手や先走りが起きる |

### 判定の基準

- **コメントの種類**: 定型の記録(画面の定型ボタン・自動処理)は `kind: note`、質問の回答は `answer`、取り下げは `withdraw`、差し戻しは `reject`、完了報告は `report` を持つ。判定は種類で行い、本文の絵文字は見ない
- **最新コメント**(needsResponse・answered の判定)には、自動処理(actor=system)と `kind: note` を数えない
- **停滞(AI側)**: 名指しのAIが24時間着手しない物と、締切3日以内の未着手だけを停滞とする。共有プールの未着手は止まっているのではなく順番待ちなので「AI待ち」として件数だけ出す
- **AI待ちの件数**: 共有プール(名指しなし)のAI委任の Todo のうち、先送り中でも占有中でもない物。ホームと `start_session` の `queueLength` は同じ関数(`isQueued`)で数える
- **回答済み(answered)**: 人間の最新コメントが回答で、その後AIが触っていない物。AI担当と、AIが質問した人間担当(質問したセッションにだけ出す)
- **返信待ち(needsResponse)**: 判断待ちは除く。質問中のコメントは回答の経路で扱う
- **履歴**: 同じ人が1分以内に続けて更新したら、直前の「更新」の記録に重ねる
- **停滞(人間側)**: 待ち8日・Backlog 14日・日付なしTodo 14日。更新日時と人間の最新コメントの遅い方で測る。週次の「このまま」は記録を残すので、判断済みの物を翌週に蒸し返さない

## 7. MCP

アプリ自体が `/api/mcp`(Streamable HTTP)を提供する。実装は `app/api/mcp/route.ts` で、`lib/` を直接呼ぶ。
接続は Bearer トークンと `X-Actor-Id` ヘッダーで行う。手順は [AI-PROMPT.md](AI-PROMPT.md) を参照。

ツールは13種ある。

| 分類 | ツール |
|---|---|
| 状況把握 | `start_session` / `next_ai_tasks` / `list_tasks` / `get_task` / `get_stats` |
| 着手 | `claim_task` / `get_briefing` / `update_task` |
| 報告・相談 | `add_comment` / `ask_human` / `complete_task` |
| 起票・削除 | `create_task` / `delete_task` |

stdio 版(`mcp/server.mjs`)はリモートMCPと機能がずれて壊れていたため削除した。

## 8. 今後の予定

予定と変更履歴は [ROADMAP.md](ROADMAP.md) にまとめる。この文書は現在の仕様だけを書く。
