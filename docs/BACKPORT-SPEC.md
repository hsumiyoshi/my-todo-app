# AIワークオーダー機能 逆輸入仕様書(デスクトップWeb限定)

> **この文書は v45 時点の仕様で凍結している。** 以降の変更(繰り返しタスク・自動承認・
> 完了報告の必須化・質問の取り下げなど)は反映していない。最新の挙動は `docs/DESIGN.md` と
> `docs/ROADMAP.md` を正とする。移植時に差分が必要なら ROADMAP の 2026-10 以降の節を読む。

既存の自作TODOアプリ(職場・貸与PC)に、my-todo-app(v45)で実証済みの機能を移植するための仕様。
**モバイル対応・PWA・プッシュ通知は対象外**。技術スタックは問わない(本家はNext.js+SQLiteだが、
仕様はDDLとHTTP API・不変条件で記述する)。

本仕様の機能は5周の敵対的レビューと、実際に運用するAIセッションからの3件の改修報告を経て
固まったもの。**§9「落とし穴」は本家が実際に踏んだバグの再発防止リストなので必ず読むこと。**

---

## 0. 全体像: ワークオーダーループ

このシステムの核は「タスク管理」ではなく、人間1人とAIセッション群の間の

```
発注(人間/AI起票) → claim(着手宣言) → 実行 → ask_human(質問) ⇄ 回答
                → complete(report付き完了) → 検収(人間が承認/差し戻し) → [差し戻しなら再実行へ]
```

という**往復が閉じたループ**。個々の機能は全てこのループの部品であり、
移植の最小単位は §2〜§6(これで一周が閉じる)。§7以降は独立に足せる。

---

## 1. データモデル(追加分のDDL・SQLite方言)

既存の tasks テーブルに列を追加し、テーブルを3つ新設する。

```sql
-- tasks への追加列
ALTER TABLE tasks ADD COLUMN assignee_type TEXT NOT NULL DEFAULT 'human'; -- 'human' | 'ai'
ALTER TABLE tasks ADD COLUMN assignee_id   TEXT;  -- 担当AI識別子。NULL=共有プール
ALTER TABLE tasks ADD COLUMN acceptance    TEXT;  -- 受け入れ条件(完了の定義)
ALTER TABLE tasks ADD COLUMN completed_at  TEXT;  -- ISO8601
ALTER TABLE tasks ADD COLUMN completed_by  TEXT;  -- 完了操作のactor
ALTER TABLE tasks ADD COLUMN reviewed_at   TEXT;  -- 検収日時(人間による承認)
ALTER TABLE tasks ADD COLUMN reviewed_by   TEXT;
ALTER TABLE tasks ADD COLUMN claimed_by    TEXT;  -- 作業占有中のactor
ALTER TABLE tasks ADD COLUMN claimed_at    TEXT;

-- 全操作の監査ログ(既存に相当があれば actor / action / detail を揃える)
CREATE TABLE activity_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL,
  actor   TEXT NOT NULL,          -- 'human' | 'ai:<id>' | 'system'
  action  TEXT NOT NULL,          -- create/update/status_change/comment/review/claim/delete
  detail  TEXT,                   -- JSON
  created_at TEXT NOT NULL
);

-- AI→人間の構造化質問
CREATE TABLE questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id  TEXT NOT NULL,
  asked_by TEXT NOT NULL,
  text     TEXT NOT NULL,
  options  TEXT,                  -- JSON配列。空なら自由記述
  answer   TEXT,
  answered_by TEXT,
  answered_at TEXT,
  created_at  TEXT NOT NULL
);

-- 一度きりマイグレーションのフラグ置き場(§9-2参照。必須)
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
```

### actor の規約

- 全ての書き込みAPIは操作主体を記録する。UI(セッションCookie)= `human`、
  API/MCP = `Bearer <token>` + `X-Actor-Id: <id>` ヘッダ → `ai:<id>`、自動処理 = `system`
- `X-Actor-Id` 欠落は `ai:unknown` として受理するが、**UIでは琥珀色の「⚠ ID未設定」として
  異常表示する**(黙って通すと監査が腐る)

---

## 2. 質問箱(ask_human)— AI→人間の判断要求

**目的**: AIの実効スループットは人間の判断レイテンシに律速される。質問をコメントに埋めず、
未回答が機械judgableなキューにする。

- `POST /api/questions {taskId, text, options?}`(AIのみが発行する想定)
  1. **先に**タスクを `status=waiting` に遷移(§4のclaim解除も発火)。**遷移が拒否されたら
     質問レコードを作らない**(順序を逆にすると拒否セッションの孤児質問が残る — 実際に起きた)
  2. questionsにINSERT
- `POST /api/questions/:id/answer {answer}` — **actor=humanのみ**(AIの自己回答は400)
  1. 回答を記録し、回答内容をコメント(`💬 回答: …`)として履歴にも残す
  2. そのタスクに未回答の質問が残っていなければ `waiting → todo` に自動復帰
  3. 二重回答は400 "already answered"(UIはエラーを表示して一覧を更新)
- **UI(❓ベル)**: 全ページのヘッダに常駐。バッジ=未回答数。パネルで1件ずつ表示し、
  選択肢は**「1回目クリック=選択、2回目=確定」の2段階**(回答は取り消せないため誤操作防止)。
  数字キー1-9で選択(**入力欄フォーカス中は無効**にすること — 自由入力の1文字目と衝突する)。
  複数質問は◀▶+俯瞰リストで移動

## 3. 検収キュー — AIの完了に人間のゲートを通す

**目的**: AI完了が9割を占める運用では、検収がないと「誰にも読まれないdone」が積み上がる。

- 完了の記録: statusがdoneに遷移した時、`completed_at=now, completed_by=actor` を書き、
  **`reviewed_at/reviewed_by をNULLにリセット**(再完了を再検収対象にする)
- **未検収の定義**: `status='done' AND completed_by LIKE 'ai:%' AND reviewed_at IS NULL`
- `GET /api/review` — 未検収一覧(**古い順**=待たせている順)
- `POST /api/review/:id {action:'approve'|'reject', reason?}` — **actor=humanのみ**。さらに:
  - 対象が `done` でなければ400 / 既に `reviewed_at` があれば400(冪等性と誤爆防止)
  - approve: reviewed_at/by を記録、activity `review {result:'approve'}`
  - reject: 理由を `🔙 差し戻し: <理由全文>` コメント+activity `review {result:'reject', reason}`
    として記録し、**status=todo に自動で戻す**(帰り道。§6でAIに届く)
- **UI(/review)**: 左=受け入れ条件、右=AIの最終報告コメントの2カラム。`a`=先頭を承認、
  `r`=差し戻し(**インラインの複数行テキストエリア**。window.prompt禁止 — 1行しか書けず
  IMEと相性最悪)。キー連打ガード(busyフラグ+操作後500msロック。stale closure注意)
- サイドバーに「検収 n」バッジ

## 4. claim — 着手宣言(二重着手防止)

**目的**: 複数AIセッション時代の作業占有。**規律ではなく状態遷移で管理する**のが要諦。

- `POST /api/tasks/:id/claim` → `claimed_by=actor, claimed_at=now`。
  他actorのアクティブな占有(24h以内)があれば409。done/archivedへは400
- **書き込みガード**: 他AIセッションがアクティブに占有中のタスクへの
  AI actorのupdate/completeは400(人間とsystemは常に通す)
- **自動解除(最重要)**: 明示的なreleaseは**作らない**(呼び忘れが故障点になる)。
  - **doingへの遷移だけがclaimを維持**。それ以外への遷移(done/waiting/todo/backlog/…)で解除
  - 担当が `human` に変わった時点でも解除
  - 24時間で自動失効(失効=セッションが作業中に死んだシグナル。§7のレーダーに出す)

## 5. briefing — タスク1件の完全な作業指示書

`GET /api/tasks/:id/briefing` → Markdown。AIが着手前に1コールで文脈を取り戻すためのもの。
含めるもの(上から順):

1. タイトル/ステータス/期限/優先度/タグ/見積り
2. 説明、**受け入れ条件**、関連資料リンク
3. **⚠ 直近の差し戻し(全文)** — 🔙コメントの最新1件。**絶対に切り詰めない**(差し戻し理由は
   ループの生命線。1行に切ったら次のセッションが同じ失敗をする — 実際に起きた)
4. 過去の質問と回答(Q/A全文)、未回答の質問(あれば「保留のはず」と明記)
5. 前回の完了報告(全文)、直近コメント(新しい順・600字まで)
6. 同じタグの進行中タスク(文脈参考・5件まで)
7. 進め方の定型文(claim→迷ったらask_human→report付きcomplete→勝手に削除しない)

## 6. start_session — セッション開始の状況同期(1コール)

AIセッションが冒頭で必ず呼ぶ。**運用ルールはツール側に埋め込み、貼るプロンプトは1行にする**:
「まず start_session を呼び、返ってきた guide に従って」

返却(全て**呼び出し元のX-Actor-Idで自動スコープ**。引数で絞る方式は絞り忘れが故障点):

```jsonc
{
  "delegatedTodo":   [/* assignee=ai & todo。他セッションのアクティブclaimと他AI宛は除外 */],
  "rejected":        [/* 最新の検収判断がrejectの未完了タスク+理由全文。最優先 */],
  "needsResponse":   [/* 人間の最新コメントにAI未応答のタスク+コメント本文。
                        🔙差し戻し・💬回答コメントは専用経路があるので除外 */],
  "openQuestions":   [/* 未回答の質問 */],
  "unreviewedCount": 0,
  "unreviewedByOrigin": {"aiCreated": 0, "humanCreated": 0},
  "stale":           [/* §7のレーダー項目 */],
  "guide": "優先順: 1) rejected 2) needsResponse 3) delegatedTodoからclaim→briefing→着手 …"
}
```

**担当スコープの規則**: `assignee_id` 一致 or NULL(共有プール)のタスクだけを返す。
AI起票のAI委任は既定で起票者自身が担当、人間起票はNULL。

## 7. ホライズン+停滞レーダー(デフォルト画面)

**目的**: 実運用の整理軸は期限(予定日はほぼ使われない — 実測)。

- **ホライズン**: 未完了タスクを期限で「超過/今日/明日/今週(日曜まで)/来週以降/期限なし」に
  グルーピング。行ホバーで「今日/明日/+1w」ワンクリックリスケ(+1wは**今日**基準。
  元期限基準だと超過タスクに押しても超過のまま)
- **停滞レーダー**(ホライズン上部に最大3件・レーダー掲載分はグループから除外して二重表示しない):
  - `ai_backlog`: assignee=ai なのに backlog(どのAIからも見えない罠。作成/更新時に警告も返す)
  - `claim_expired`: claimが24h失効(=セッション死亡の検知)
  - `ai_unstarted`: AI委任todoが24h未着手
  - `waiting_stale`: 待ちのまま5日
  - `backlog_stale`: backlogで14日放置(日付なし)

## 8. その他の移植候補(独立・任意)

- **コメントのリッチ化**: actor別バッジ(自分=緑/AI=紫/自動=灰/⚠ID未設定=琥珀)+左ボーダー、
  軽量Markdown(**太字**・`code`・```ブロック```・箇条書き・URL自動リンク・#見出し)。
  **Reactノード組み立てでレンダリング(innerHTML禁止)**。コードブロックはカード内で
  横スクロール(コンテナ全チェーンに min-width:0、グリッドは minmax(0,1fr))
- **クイック追加記法**: `#タグ due:tomorrow sched:today every:week @ai p1 ac:受け入れ条件`(`proj:` と `status:` は2026-10に廃止。置き場は追加UIの選択か status 引数)
  (`ac:`は行末まで。ただし末尾の他トークンは救出する。全角コロン許容。
  **tomorrow計算はtoISOString禁止** — UTC変換でJSTの日付が巻き戻る)
- **キーボード**: j/k選択(**行indexでなくタスクIDで追跡** — 行が消えると隣に誤爆する)、
  x=完了⇔**直前ステータスへ復元**(履歴から)、s=巡回(**archivedは除外**、Shift+Sで逆)、
  e=展開(j/kで展開追従)、c=コピー、n=追加、f=検索、g+キーでビュー移動、Ctrl+K=パレット
- **検索**: タイトル・説明に加えて**コメント本文**も対象(AIとの合意はコメントに溜まる)
- **統計KPI**: 完了数は**completed_atベース**(status_changeログ基準だとstatus:done直作成が
  永久に数えられない)。検収待ち/検収通過率30d/差し戻し数/未回答質問数/平均応答時間
- **週次レビュー**: backlog+待ちを古い順に1件ずつ「1このまま/2今週やる/3寝かす/4Archive」。
  **アクション直前に現在statusを再確認**(裏でdoneになった物を巻き戻さない)
- **tickler(浮上日)**: backlog+scheduled_dateが来たらtodoへ自動昇格(actor=system)。
  寝かせ中はリマインダー・週次から除外(SQLの除外条件は**NULLを明示的に考慮**)

## 9. 落とし穴リスト(本家が実際に踏んだもの。移植時の必読)

1. **人間ゲートはサーバーで強制する**。検収・質問回答のactor検証をUIだけでやると、
   REST経由でAIが自己承認できてしまう(実際に起きた)
2. **一度きりのマイグレーションはmetaフラグで一度きりを保証する**。
   「冪等だから毎回流してよい」backfillが再起動のたびに未検収を検収済みに塗り潰した
   (このプロジェクト最悪のバグ)
3. **編集フォームは「触ったフィールドだけ」PATCHする**。全フィールド送信は、古いキャッシュで
   初期化されたフォームが他者(AI)の変更を黙って書き戻す(assigneeが勝手に戻る事故)
4. **claim・既読などの状態は、規律(明示呼び出し)ではなく状態遷移・接続情報で解く**。
   「覚えておいて呼ぶ」方式は3回破綻した
5. **副作用は本体の書き込みが成功した後に**。report用コメント→ステータス遷移の順で書くと、
   遷移が拒否されたセッションの偽レポートだけが残る
6. **日付計算にtoISOString/UTCを混ぜない**(JSTで日付が巻き戻る)。日付バリデーションは
   YYYY-MM-DD+実在チェック(2026-13-99が素通りしてsort比較を汚す)
7. **自動保存はデバウンス中の離脱でも失わない**(クローズ時flush+失敗時の退避と再試行+
   「⚠ 保存できていません」表示)。空の入力欄が「1文字目でアンマウント」しない条件式に注意
8. **通知は操作者を見て抑制**(自分の操作を自分にプッシュしない)、同一タスクの多重掲載は
   主従を決めて1箇所に(レーダー>期限グループ、rejected>needsResponse)
9. **activity/コメントは上限つきで返す**(サーバー200件+UI段階表示。数千件で詳細画面が死ぬ)
10. ツールのdescriptionは実挙動と同期させる(嘘の説明はAIを確実に迷わせる)

## 10. 移植の推奨順序

1. §1 データモデル+actor記録(全ての土台)
2. §3 検収キュー(最小の人間ゲート。UI 1画面+API 2本)
3. §2 質問箱 → §6 start_session(往復が閉じる)
4. §4 claim(セッションが2つ以上になったら)
5. §5 briefing、§7 ホライズン+レーダー
6. §8 は好みで
