import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { sql } from "drizzle-orm";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import * as schema from "./schema";
import { takesBackWithOptions } from "./answerTarget";
import { setupOkaeshi } from "./okaeshi/schema";
import { setupBookmarks } from "./bookmarks/schema";
import { setupItems } from "./items/schema";
import { setupMind } from "./mind/schema";
import { setupGlossary } from "./glossary/schema";
import { setupThree } from "./three/schema";
import { setupLifeplan } from "./lifeplan/schema";
import { setupSuggest } from "./suggest/schema";
import { normText } from "./graphSearch";
import { nextMoved, readDetail, type Moved } from "./moved";
import { SECRETARY_PEN } from "./pen";

const BOOTSTRAP_SQL = `
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'inbox',
  due_date TEXT,
  scheduled_date TEXT,
  time_block_start TEXT,
  time_block_end TEXT,
  estimate_min INTEGER,
  actual_min INTEGER,
  project TEXT,
  tags TEXT,
  priority INTEGER,
  parent_id TEXT,
  acceptance TEXT,
  links TEXT,
  assignee_type TEXT NOT NULL DEFAULT 'human',
  waiting_for TEXT,
  sort_order REAL,
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
CREATE INDEX IF NOT EXISTS idx_tasks_due ON tasks(due_date);
CREATE INDEX IF NOT EXISTS idx_tasks_scheduled ON tasks(scheduled_date);
-- 子タスクの数と並び(一覧・計画)を、表を全部読まずに引く(#457)
CREATE INDEX IF NOT EXISTS idx_tasks_parent ON tasks(parent_id);

CREATE TABLE IF NOT EXISTS activity_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_activity_task ON activity_log(task_id);
-- 通知の一覧(新しい順)と、人間の最後のコメント(滞留の判定)を、表を全部読まずに引く(#457)。
-- created_at は長い detail の後ろにあるので、索引が無いと並べ替えのたびに全行を読んでいた
CREATE INDEX IF NOT EXISTS idx_activity_created ON activity_log(created_at, id);
CREATE INDEX IF NOT EXISTS idx_activity_action ON activity_log(action, actor, task_id, created_at);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- 守りの記録(#329): ログイン・鍵の失敗・書き出し・AIの写真の取得。怪しい動きはスマホへ知らせる(lib/security.ts)
CREATE TABLE IF NOT EXISTS security_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  actor TEXT,
  ip TEXT,
  ua TEXT,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS idx_security_events_at ON security_events(at);
CREATE INDEX IF NOT EXISTS idx_security_events_kind ON security_events(kind, at);
CREATE INDEX IF NOT EXISTS idx_security_events_ip ON security_events(ip, kind);

-- 用途ごとの API の鍵(#329)。値はハッシュだけを持つ。AIの名前に結び付けた鍵は X-Actor-Id を使わない(なりすまし防止)
CREATE TABLE IF NOT EXISTS api_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  actor TEXT,
  scope TEXT NOT NULL CHECK (scope IN ('full','cron','alert','backup')),
  hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);

CREATE TABLE IF NOT EXISTS notification_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  task_id TEXT,
  sent_on TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notification_sent ON notification_log(kind, sent_on);

-- 持っている通知(#646)。画面を見ている間・まとめを待つ間の、質問・報告・返信。送るか捨てたら消す
CREATE TABLE IF NOT EXISTS push_pending (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  hold TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  url TEXT NOT NULL,
  tag TEXT NOT NULL,
  due_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
-- 通知の数の記録(#646)。種類と、どうなったかだけを残す(中身は入れない)。見直しが効いたかを数える
CREATE TABLE IF NOT EXISTS push_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  outcome TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_push_log_at ON push_log(at);
-- 急ぎの知らせ(#877)。AI が出し、人間が「見た」を押すまで、画面の一番上に赤い帯で出す
CREATE TABLE IF NOT EXISTS urgent_alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL,
  actor TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL,
  seen_at TEXT,
  seen_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_urgent_alerts_seen ON urgent_alerts(seen_at);
CREATE INDEX IF NOT EXISTS idx_urgent_alerts_actor ON urgent_alerts(actor, created_at);
-- AI の画面で「あとで」にしまったやり取り(#998)。しまった時刻だけを持つ。
-- しまった後に AI か人間が書くか、次の朝(7時)になると、しまっていない扱いに戻る(行は残っても効かない。lib/aside.ts)
CREATE TABLE IF NOT EXISTS ai_aside (
  task_id TEXT PRIMARY KEY,
  at TEXT NOT NULL
);
-- 「あとで」にしまった記録(#1625)。ai_aside はタスクごとに最後の1回だけなので、回数を数えるために1回ずつ残す(lib/replyStats.ts)
CREATE TABLE IF NOT EXISTS aside_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_aside_log_at ON aside_log(at);
-- AI がタスクの人間のコメントを読んだ時刻(#879)。読まずに別の件を書くと、人間のコメントが答えた事になって消えていた
CREATE TABLE IF NOT EXISTS ai_reads (
  task_id TEXT NOT NULL,
  actor TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (task_id, actor)
);
-- 受付のチャット(#1156)。AI の画面で、受付の AI(Claude API)と話す。lib/chat/ が使う。
-- 1つの話 = chat_conversations の1行。話の中の発言は chat_messages に足すだけで、書き換えない
-- (Claude API は、前の発言が1文字でも変わると、考えた跡とキャッシュを捨てる)
CREATE TABLE IF NOT EXISTS chat_conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at TEXT NOT NULL,
  last_at TEXT NOT NULL,
  closed_at TEXT
);
-- content は API に送る形(JSON の配列)。text は画面に出す文(人間の発言・受付の返事。道具の結果は null)。
-- task_id は、人間の発言から1回押して作ったタスク。told_at は、それを受付に伝えた時刻
CREATE TABLE IF NOT EXISTS chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  text TEXT,
  task_id TEXT,
  told_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_messages_conv ON chat_messages(conversation_id, id);
-- 受付が出したタスクの札。人間が押すと task_id が付き、外すと dismissed_at が付く
CREATE TABLE IF NOT EXISTS chat_proposals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL,
  message_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  assignee TEXT NOT NULL,
  scheduled_date TEXT,
  due_date TEXT,
  task_id TEXT,
  dismissed_at TEXT,
  told_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_proposals_conv ON chat_proposals(conversation_id, id);
-- Claude API を1回呼ぶごとの使った量と費用(ドル)。月の合計で止める(lib/chat/cost.ts)
CREATE TABLE IF NOT EXISTS chat_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  conversation_id INTEGER,
  model TEXT NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  cache_read_tokens INTEGER NOT NULL,
  cache_write_tokens INTEGER NOT NULL,
  cost_usd REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_usage_at ON chat_usage(at);
-- 受付のチャットに添えた写真(#1177)。message_id の人間の発言に付く。data は画面が縮めた後の画像。
-- 発言の content には {"type":"chat_image","id":...} だけを置き、API に送る時に画像へ広げる(lib/chat/images.ts)
CREATE TABLE IF NOT EXISTS chat_images (
  id TEXT PRIMARY KEY,
  message_id INTEGER NOT NULL,
  position INTEGER NOT NULL,
  mime TEXT NOT NULL,
  width INTEGER,
  height INTEGER,
  bytes INTEGER NOT NULL,
  data BLOB NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_images_msg ON chat_images(message_id, position);
-- 秘書の窓の発言に添えた、PDF と文字のファイル(#1794)。写真と同じく、発言の content には {"type":"chat_file","id":...} だけを置く(lib/chat/files.ts)。
-- readable=0 は、Claude が中身を受け付けなかった物。続けて送ると話が毎回断られるので、名前だけを送る
CREATE TABLE IF NOT EXISTS chat_files (
  id TEXT PRIMARY KEY,
  message_id INTEGER NOT NULL,
  position INTEGER NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  readable INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  data BLOB NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_files_msg ON chat_files(message_id, position);
-- 窓の設定(画面で入れた API の鍵・秘書の呼び名・質問の今日はここまで)。バックアップの写しからは、鍵など秘密の行を消す(app/api/backup。残す物は lib/chat/settings.ts の BACKUP_KEEP_SETTINGS)
CREATE TABLE IF NOT EXISTS chat_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
-- 受付の「頼み」(#1225)。人間がよく頼む事を、短い名前と手順で残す。名前で呼ぶと、受付に手順を渡す(lib/chat/skills.ts)。
-- name は NFKC にそろえて前後の空白を除いた形。大文字と小文字の違いでは重ねない(NFKC で全角の英字も半角になる)
CREATE TABLE IF NOT EXISTS chat_skills (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  steps TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL,
  asked_by TEXT NOT NULL,
  text TEXT NOT NULL,
  options TEXT,
  answer TEXT,
  answered_by TEXT,
  answered_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_questions_task ON questions(task_id);

-- タスクの依存関係(task_id は depends_on が終わるまで着手できない)
CREATE TABLE IF NOT EXISTS task_deps (
  task_id TEXT NOT NULL,
  depends_on TEXT NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  PRIMARY KEY (task_id, depends_on)
);
CREATE INDEX IF NOT EXISTS idx_task_deps_on ON task_deps(depends_on);

-- 日付の注記(その日がどういう日か: 幼稚園の振替休日・誕生日など)。yearly=1 は毎年の同じ月日
CREATE TABLE IF NOT EXISTS day_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  label TEXT NOT NULL,
  yearly INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_day_notes_date ON day_notes(date);

-- 逆引きリファレンス(仕事の節目で当てる型)。正はこの表で、事業AIが set_reference で直す
CREATE TABLE IF NOT EXISTS reference_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scene INTEGER NOT NULL,
  scene_title TEXT NOT NULL,
  scene_when TEXT,
  pattern TEXT NOT NULL,
  note TEXT NOT NULL,
  source TEXT,
  source_url TEXT,
  sort INTEGER NOT NULL
);
-- 型を当てた記録(どの型が使われ、どれが使われていないかを見る)
CREATE TABLE IF NOT EXISTS reference_uses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scene INTEGER NOT NULL,
  pattern TEXT NOT NULL,
  task_id TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reference_uses_pattern ON reference_uses(pattern);

-- タスクに付けた写真(#239)。写真から取り込む時に、取り込みのタスクへ付ける
CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  mime TEXT NOT NULL,
  width INTEGER,
  height INTEGER,
  bytes INTEGER NOT NULL,
  data BLOB NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_attachments_task ON attachments(task_id);

-- タスクに添えたファイル(#1794)。PDF と文字のファイル。写真の表とは分ける(写真の枚数・番号・AI への渡し方が変わらないように)。
-- 中身(data)は最後に置く。前の列だけを読めば、重い中身を読まずに済む(#457)
CREATE TABLE IF NOT EXISTS task_files (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  info TEXT,
  data BLOB NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_task_files_task ON task_files(task_id);

-- 画面の行き来の記録(#359)。画面の道・時刻・滞在の長さ・端末の別だけで、タスクの中身は入れない(lib/pageLog.ts)
CREATE TABLE IF NOT EXISTS page_views (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  path TEXT NOT NULL,
  from_path TEXT,
  stay_ms INTEGER,
  src TEXT,
  device TEXT NOT NULL,
  app INTEGER NOT NULL DEFAULT 0,
  sid TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_page_views_at ON page_views(at);

-- 定期の仕事の記録(#596)。回ごとに、動いた時刻と1行の結果だけを残す(lib/jobRuns.ts)
CREATE TABLE IF NOT EXISTS job_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  job TEXT NOT NULL,
  actor TEXT NOT NULL,
  ok INTEGER NOT NULL DEFAULT 1,
  summary TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_job_runs_at ON job_runs(at);

-- 週次レビューの最初に、自分の言葉で書いた答え(#380)。週ごとに1件で、人間の画面だけが読み書きする(lib/reflections.ts)
CREATE TABLE IF NOT EXISTS reflections (
  week TEXT PRIMARY KEY,
  concern TEXT NOT NULL DEFAULT '',
  wish TEXT NOT NULL DEFAULT '',
  let_go TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- きのうの会話を思い出す札と、自分だけの日記(#1215)。日ごとに1件。人間の画面だけが読み書きする(lib/recall.ts)
CREATE TABLE IF NOT EXISTS day_recalls (
  day TEXT PRIMARY KEY,
  note TEXT NOT NULL DEFAULT '',
  seen_at TEXT,
  closed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 計画のメモ(#736)。計画ごとに、目的・終わりの形・切り方の考えを1行ずつ。
-- key は lib/plans.ts の計画のキー(親子は親のID、題名の頭の【名前】は "label:名前")
CREATE TABLE IF NOT EXISTS plan_notes (
  key TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  purpose TEXT NOT NULL DEFAULT '',
  finish TEXT NOT NULL DEFAULT '',
  why TEXT NOT NULL DEFAULT '',
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 計画の節目(#1776)。「いつまでに、何ができているか」を、計画ごとに2つから5つ。担当の AI が案を書き、人間が決める(lib/milestones.ts)。
-- state は draft(案)/ on(決まった)/ no(人間が「違う」と答えた案)/ old(前に決めていた物)。first_due は、はじめに決めた日で、動かしても消さない。
-- fixed は外との約束の日(動かさない)。task_ids と fixed_ids は段のタスクの ID(JSON)
CREATE TABLE IF NOT EXISTS plan_miles (
  id TEXT PRIMARY KEY,
  plan_key TEXT NOT NULL,
  state TEXT NOT NULL,
  pos INTEGER NOT NULL,
  text TEXT NOT NULL,
  due TEXT NOT NULL,
  first_due TEXT NOT NULL,
  fixed INTEGER NOT NULL DEFAULT 0,
  task_ids TEXT NOT NULL DEFAULT '[]',
  fixed_ids TEXT NOT NULL DEFAULT '[]',
  moved_at TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  approved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_plan_miles_key ON plan_miles(plan_key, state);
-- 節目の案と、日を直す案への、人間の答え(#1776)。kind は draft(節目の案)/ late / over / early(日を直す案)。
-- detail は出した案の中身、undo は元に戻すための前の値(どちらも JSON)。note は「違う」に添えた訳
CREATE TABLE IF NOT EXISTS plan_mile_answers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  plan_key TEXT NOT NULL,
  mile_id TEXT,
  kind TEXT NOT NULL,
  answer TEXT NOT NULL,
  note TEXT,
  detail TEXT NOT NULL DEFAULT '{}',
  undo TEXT NOT NULL DEFAULT '{}',
  at TEXT NOT NULL,
  undone_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_plan_mile_answers_key ON plan_mile_answers(plan_key, at);

-- 一度きりのマイグレーションを一度きりにするためのフラグ置き場
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- AI が変えた物(#1227)。AI が人間の物(人間の担当のタスク・日の注記)を足した・変えた・消した記録。
-- kind は task_add / task_change / task_delete / note_add / note_delete。
-- before・after は、変えた欄だけの JSON(変える前と後)。title はその時の題名(注記なら注記の文)
CREATE TABLE IF NOT EXISTS ai_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  kind TEXT NOT NULL,
  task_id TEXT,
  seq INTEGER,
  title TEXT,
  note_id INTEGER,
  date TEXT,
  before TEXT,
  after TEXT
);
CREATE INDEX IF NOT EXISTS idx_ai_changes_at ON ai_changes(at);
-- 人間が見た印と、AI への一言(#1227)。key は ai_changes の行(c:番号)か、記録の前の履歴(a:履歴の番号・n:注記の番号)。
-- target は一言を読む AI(作業用の子は受付の親に寄せる)。what は一言を書いた時の、何の件かの短い文
CREATE TABLE IF NOT EXISTS ai_change_reviews (
  key TEXT PRIMARY KEY,
  seen_at TEXT,
  note TEXT,
  note_at TEXT,
  target TEXT,
  what TEXT
);
CREATE INDEX IF NOT EXISTS idx_ai_change_reviews_target ON ai_change_reviews(target, note_at);
-- 記録を始めた時刻。これより前の分は、履歴(activity_log・day_notes)から読む(変える前の値は無い)
INSERT OR IGNORE INTO meta (key, value) VALUES ('ai_changes_since', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

-- クローン(#1261)の段1。人間のやりたい事の表を、クローン(Claude API)が案にし、人間が決める。lib/clone/ が使う。
-- 段1でクローンが書くのは、この3つの表と chat_usage(source = 'clone')だけ。タスク・コメント・質問には書かない。
-- 段3で人間が任せた種類の質問だけは、人間の答えと同じ道で答える(answered_by = 'clone'。下の clone_answers)。
-- やりたい事の案。original_text・original_weight は、クローンが最初に出した形(人間の直しから学ぶ)。
-- edited は、人間が文か重みを変えて決めた印。replaces_id は、決めたやりたい事の言い直しの案(決めると、元を外す)
CREATE TABLE IF NOT EXISTS clone_wants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL,
  reason TEXT NOT NULL,
  weight TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'proposed',
  original_text TEXT NOT NULL,
  original_weight TEXT NOT NULL,
  edited INTEGER NOT NULL DEFAULT 0,
  replaces_id INTEGER,
  run_id INTEGER,
  created_by TEXT NOT NULL DEFAULT 'clone',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  decided_at TEXT,
  dropped_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_clone_wants_status ON clone_wants(status, updated_at);
-- クローン自身の決まり(自分を直す仕組み)。週のふり返りで案にし、人間が採った物だけを、次の回から読む
CREATE TABLE IF NOT EXISTS clone_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL,
  why TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'proposed',
  run_id INTEGER,
  created_by TEXT NOT NULL DEFAULT 'clone',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
-- クローンが動いた記録。kind は wants(表を見直す)/ review(週のふり返り)。trigger は weekly / button。
-- status は running / ok / failed / skipped。stats は、ふり返りの時にアプリが数えた数(JSON)
CREATE TABLE IF NOT EXISTS clone_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  trigger TEXT NOT NULL,
  status TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  usd REAL NOT NULL DEFAULT 0,
  summary TEXT,
  error TEXT,
  stats TEXT
);
CREATE INDEX IF NOT EXISTS idx_clone_runs_started ON clone_runs(started_at);

-- 頼み事(#1826)。人間が自分で選んで渡した1通(文か写真)と、「頼まれた」の印。lib/favor/ が使う。読めるのは人間の画面だけ。
-- favor_items は渡された物そのもの。sorted_at が空なら、まだ整えていない。target は、足す先の札が決まっている時だけ入れる。
-- screen は画面の写し(チャットの画面を撮った物)の印。読み終えると写しは消し、頼み事の文だけの行を残す。
-- via は phone・page・talk。talk で sorted_at が空の行は、「今の会話から拾って」の合図(文は持たない)
CREATE TABLE IF NOT EXISTS favor_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  text TEXT NOT NULL DEFAULT '',
  mime TEXT,
  data BLOB,
  via TEXT NOT NULL,
  target INTEGER,
  sorted_at TEXT,
  tries INTEGER NOT NULL DEFAULT 0,
  screen INTEGER NOT NULL DEFAULT 0
);
-- 札。1つの頼み事に1枚。plain は、整えずに文のまま残した訳。remind_at は、印だけの札の中身を聞く時刻。redo は、次の回で整え直す印(頼まれた回数)。
-- tries は、Claude に読ませ始めた回数。読んだ後の書き込みに失敗し続けても、同じ物に何度も費用を掛けないために数える。
-- day・part・why・steps は、いつやるか・その訳・手順。asked_at は、相手に聞く文を写した時刻(返事待ち)。
-- made は、この頼み事から作ったタスクの印(戻すと消すタスク)。held は、人間がタスクから戻した印(もう自分からはタスクにしない)
CREATE TABLE IF NOT EXISTS favors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  state TEXT NOT NULL DEFAULT 'open',
  mark TEXT,
  is_ask TEXT NOT NULL,
  what TEXT NOT NULL,
  due TEXT,
  when_text TEXT NOT NULL DEFAULT '',
  lack TEXT NOT NULL DEFAULT '[]',
  say TEXT NOT NULL DEFAULT '',
  plain TEXT,
  like_task TEXT,
  task_id TEXT,
  remind_at TEXT,
  redo INTEGER NOT NULL DEFAULT 0,
  tries INTEGER NOT NULL DEFAULT 0,
  day TEXT,
  part TEXT NOT NULL DEFAULT '',
  why TEXT NOT NULL DEFAULT '',
  steps TEXT NOT NULL DEFAULT '[]',
  asked_at TEXT,
  made INTEGER NOT NULL DEFAULT 0,
  held INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_favors_state ON favors(state, updated_at);
-- どの札が、どの物から出来たか。1通に頼み事が2つあれば、2枚の札から同じ物へつながる
CREATE TABLE IF NOT EXISTS favor_links (
  favor_id INTEGER NOT NULL,
  item_id INTEGER NOT NULL,
  PRIMARY KEY (favor_id, item_id)
);
-- クローン(#1261)の段2: AI の質問と報告への答えの下書き。lib/clone/drafts.ts と lib/clone/outcome.ts が使う。
-- target_kind は question / report。target_id は、質問なら質問の番号、報告なら報告の時刻(tasks.reported_at)。
-- ai は聞いた・報告した AI(作業用の子は受付の親)。draft は答えの中身(JSON)。
-- status は pending(人間が選ぶ前)/ used(そのまま)/ edited(直して送った)/ other(ほかの答え)/ expired(ほかの形で閉じた)/
-- answered(段3でクローンが答えた)/ dismissed(人間が案を消した。#1625)。human_choice は人間が選んだ物。held は、クローンが自分では答えなかった訳
CREATE TABLE IF NOT EXISTS clone_drafts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  ai TEXT NOT NULL,
  draft TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  human_choice TEXT,
  held TEXT,
  run_id INTEGER,
  created_at TEXT NOT NULL,
  resolved_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_clone_drafts_target ON clone_drafts(target_kind, task_id, target_id);
CREATE INDEX IF NOT EXISTS idx_clone_drafts_kind ON clone_drafts(ai, target_kind, status, resolved_at);
-- 日付なしの仕分けの下書き(#1485)。秘書が朝に1回、日付なしの人間のタスクの行き先(dest)と訳(why)を下書きする。
-- dest は week(今週やる)/ later(いつか)/ ai(AI に下調べ)/ drop(やめる候補)。lib/clone/triage.ts が使う。
-- status は pending(人間が選ぶ前)/ applied(このとおり)/ skipped(外す)/ expired(新しい下書きで置き換えた)
CREATE TABLE IF NOT EXISTS triage_drafts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL,
  dest TEXT NOT NULL,
  why TEXT NOT NULL,
  run_id INTEGER,
  created_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  decided_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_triage_drafts_status ON triage_drafts(status, task_id);
-- クローン(#1261)の段3で、人間が任せた種類。kind は「AI の名前|question」。人間が1つずつ入れ・切る。アプリが自分で入れる事は無い。
-- offered_at は「任せますか」を出した時刻。declined_at は人間が「まだ」を押した時刻(その後の10件で、また数える)
CREATE TABLE IF NOT EXISTS clone_kinds (
  kind TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0,
  enabled_at TEXT,
  disabled_at TEXT,
  offered_at TEXT,
  declined_at TEXT
);
-- クローン(#1261)が段3で答えた質問。人間の答えとは分けて残す(questions.answered_by = 'clone' と同じ物)。取り消さない
CREATE TABLE IF NOT EXISTS clone_answers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  question_id INTEGER NOT NULL,
  task_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  option TEXT NOT NULL,
  reason TEXT NOT NULL,
  draft_id INTEGER,
  run_id INTEGER,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_clone_answers_at ON clone_answers(at);
-- 秘書(#1336。#1371 で秘書長・クローンを秘書にまとめた)からの質問。人間の決め方を学ぶために、人間に聞く(1日の数は決めない。#1371)。lib/clone/asks.ts が使う。
-- options は選択肢(JSON の配列。0〜4個)。status は open(まだ)/ answered(答えた)/ dismissed(今は答えない)。
-- about は「なぜ違ったか」の質問の元(draft:下書きの番号 か judgment:札の番号)。note_id は、答えから作った決まり
CREATE TABLE IF NOT EXISTS clone_asks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL,
  options TEXT NOT NULL DEFAULT '[]',
  why TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  answer TEXT,
  about TEXT,
  note_id INTEGER,
  run_id INTEGER,
  created_at TEXT NOT NULL,
  answered_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_clone_asks_status ON clone_asks(status, created_at);
-- 計画ごとの「今の詰まり」(#1348 → #1754)。秘書(アプリの計算)が、止まっている段から選ぶ。人間は、違う時だけ「違う」を押す(lib/chief/bottleneck.ts)。
-- status は active(今の詰まり)/ resolved(タスクが済んだか片付いた)/ moved(また動き出したので、秘書が外した)/
--   cleared(人間が決めた物を、人間が外したか替えた)/ wrong(人間が「違う」と言った。もう選ばない)。1つの計画に active は1つだけ。
-- set_by は chief(秘書が選んだ)か human(人間が決めた)。why は選んだ訳の1行。quiet_at は前の形(#1348)の列で、今は使わない
CREATE TABLE IF NOT EXISTS chief_bottlenecks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  plan_key TEXT NOT NULL,
  plan_title TEXT NOT NULL,
  task_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  set_at TEXT NOT NULL,
  ended_at TEXT,
  quiet_at TEXT,
  set_by TEXT NOT NULL DEFAULT 'human',
  why TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_chief_bottlenecks_active ON chief_bottlenecks(plan_key) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_chief_bottlenecks_task ON chief_bottlenecks(task_id);
-- 止まったタスクの報告(#1754)。1日(東京の日)に1つ。朝7時に、人間の画面と朝のまとめに出す(lib/chief/stallReport.ts)。
-- made_by は ai(Claude API の回が、見立てと案を付けた)か app(作れなかった朝。数えて分かる訳だけを出す)。note は、その訳。
-- ai_only は AI だけで進む物、waiting は前の段が済めば動く物の数
CREATE TABLE IF NOT EXISTS stall_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  day TEXT NOT NULL UNIQUE,
  run_id INTEGER,
  made_by TEXT NOT NULL,
  note TEXT,
  ai_only INTEGER NOT NULL DEFAULT 0,
  waiting INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
-- 報告の1件(多くて3件)。facts は数えて分かる訳、why は見立て、plan は案(go / split / nudge / merge / rest / drop)、into_id はまとめる先、
-- step は人間の分(5分の一歩)、ai_part は AI の分、ai_id は頼む AI。asked は、担当の AI に聞いて作ったか。
-- outcome は人間の答え(used / replied / wrong。まだなら NULL)。done は何が起きたかの1行、undo は元に戻すための前の値(JSON)
CREATE TABLE IF NOT EXISTS stall_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  report_id INTEGER NOT NULL,
  pos INTEGER NOT NULL,
  task_id TEXT NOT NULL,
  facts TEXT NOT NULL,
  why TEXT,
  plan TEXT,
  into_id TEXT,
  step TEXT,
  ai_part TEXT,
  ai_id TEXT,
  asked INTEGER NOT NULL DEFAULT 0,
  outcome TEXT,
  outcome_at TEXT,
  reply TEXT,
  done TEXT,
  undo TEXT
);
CREATE INDEX IF NOT EXISTS idx_stall_items_report ON stall_items(report_id, pos);
CREATE INDEX IF NOT EXISTS idx_stall_items_task ON stall_items(task_id);
-- 秘書が担当の AI に聞いた事と、その答え(#1754)。start_session の consults に出し、answer_secretary で答える(lib/chief/consult.ts)。
-- タスクのコメントにはしない(人間への知らせが増え、タスクが動いた事にも見えるため)。ai_id は受付の AI。round は1か2
CREATE TABLE IF NOT EXISTS chief_consults (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL,
  ai_id TEXT NOT NULL,
  round INTEGER NOT NULL,
  question TEXT NOT NULL,
  asked_at TEXT NOT NULL,
  answer TEXT,
  answered_by TEXT,
  answered_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_chief_consults_task ON chief_consults(task_id, asked_at);
-- 道筋(#1757)。目的から今までを、何に困っていたか → 考えた案 → 決めた事 → だから次は、の段で並べた話(lib/paths.ts)。
-- steps と ahead は JSON(形は lib/pathRules.ts)。計画とは、段に書いたタスクの番号でつながる。
-- checked_at は、AI が人間の答えと見比べた時刻。この後に来た答えが、まだ道筋に入っていない物
CREATE TABLE IF NOT EXISTS paths (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  purpose TEXT NOT NULL,
  steps TEXT NOT NULL,
  ahead TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  checked_at TEXT NOT NULL
);
-- 今夜の順番(#1759)。秘書が毎晩、夜にやる物へ順番と訳を付ける(lib/evening/)。day は日付。note は、見立てを作れなかった時の訳。
-- rest_at は、人間が「今夜は休む」を押した時刻
CREATE TABLE IF NOT EXISTS evening_orders (
  day TEXT PRIMARY KEY,
  run_id INTEGER,
  note TEXT,
  created_at TEXT NOT NULL,
  rest_at TEXT
);
-- 順番の1件。kind は秘書の見分け(hands / think / pick / reply / day)。moved は、人間が「これを先にやる」を押した印(秘書が次の晩に読む)。
-- state は NULL(まだ)/ running(やっている)/ done(済んだ)/ later(今夜はやらない)。done_text は何が起きたかの1行、undo は元に戻すための前の値(JSON)
CREATE TABLE IF NOT EXISTS evening_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  day TEXT NOT NULL,
  task_id TEXT NOT NULL,
  pos INTEGER NOT NULL,
  kind TEXT NOT NULL,
  minutes INTEGER NOT NULL,
  why TEXT,
  first_step TEXT,
  moved INTEGER NOT NULL DEFAULT 0,
  state TEXT,
  state_at TEXT,
  done_text TEXT,
  undo TEXT,
  UNIQUE(day, task_id)
);
CREATE INDEX IF NOT EXISTS idx_evening_items_task ON evening_items(task_id, day);
-- 秘書を1人にまとめる(#1371)。育ちの記録で、窓に出した1行(一致率が上がった・新しく任された)。lib/clone/growth.ts が書く。
-- key は同じ事を二度出さないための印(rate:週の始まり・kind:種類:任せた時刻)。通知は送らない。窓の話の中に、出した時刻の所で出す
CREATE TABLE IF NOT EXISTS clone_growth_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL UNIQUE,
  text TEXT NOT NULL,
  conversation_id INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_clone_growth_lines_conv ON clone_growth_lines(conversation_id, created_at);
-- 声の会話(#1825)。Claude アプリの音声モードから、MCP の live_* の道具で使う(lib/live)。
-- key は、会話を始めた時に渡した印。話の要約を受け取った時か、何かを変えた時に1行できる。
-- about は話の要約、summary は決まった事・思いつき・次の一歩(どちらも JSON。話し相手の AI が書いて送る。音と、話した言葉の全文は受け取らない)。
-- conversation_id は、カードを出す秘書の窓の話。last_at は、最後に何かが届いた時刻。
-- told_at は最後に要約が届いた時刻、led_at と led は秘書が仕切った所まで(#1837。led_at が told_at と違えば、まだの分がある)
CREATE TABLE IF NOT EXISTS live_talks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL,
  actor TEXT NOT NULL,
  started_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  conversation_id INTEGER NOT NULL,
  summary TEXT,
  about TEXT,
  last_at TEXT,
  told_at TEXT,
  led_at TEXT,
  led TEXT,
  UNIQUE(key, actor)
);
CREATE INDEX IF NOT EXISTS idx_live_talks_conv ON live_talks(conversation_id, created_at);
-- 声で決めた物(今日やるの印・メモ・やる時刻)。said は人間が言った言葉、undo は戻す時に使う前の値(JSON)
CREATE TABLE IF NOT EXISTS live_acts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  talk_id INTEGER NOT NULL,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  task_id TEXT NOT NULL,
  text TEXT NOT NULL,
  said TEXT NOT NULL,
  undo TEXT NOT NULL,
  undone_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_live_acts_talk ON live_acts(talk_id);

-- 旧ステータス体系からの移行(next/in_progress/someday → todo/doing/backlog)
UPDATE tasks SET status = 'todo'    WHERE status = 'next';
UPDATE tasks SET status = 'doing'   WHERE status = 'in_progress';
UPDATE tasks SET status = 'backlog' WHERE status = 'someday';
`;

type DB = BetterSQLite3Database<typeof schema> & { $client: Database.Database };

const globalForDb = globalThis as unknown as { __todoDb?: DB };

function createDb(): DB {
  const dbPath = process.env.DATABASE_PATH ?? path.join(process.cwd(), "data", "todo.db");
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const sqlite = new Database(dbPath);
  sqlite.pragma("journal_mode = WAL");
  // 「書けた」と返した物は、その場でボリュームに届ける(#1500)。better-sqlite3 は、WAL のファイルを開き直した時
  // (本番の起動のたび)の既定を NORMAL にしてあり、書くたびには届けない(最大30秒ほど、マシンの記憶の中にだけある)。
  // 反映でマシンが急に止まった時、その間の書き込み(人間とAIのコメント・質問)が消えた
  sqlite.pragma("synchronous = FULL");
  // SQLite 自身の読み込み置き場は 4MB にする(#457)。better-sqlite3 の既定は1接続 16MB で、同じ頁を OS も持つ。
  // WAL は書き戻した後 1MB まで縮める(既定では一度伸びたまま残る)
  sqlite.pragma("cache_size = -4000");
  sqlite.pragma("journal_size_limit = 1048576");
  // 探す時の揃え方(全角と半角・大文字と小文字の違いを消す)を、SQL から呼べるようにする(#644。lib/tasks.ts の listTasks が使う)
  sqlite.function("norm_text", { deterministic: true }, (v: unknown) => (typeof v === "string" ? normText(v) : null));
  sqlite.exec(BOOTSTRAP_SQL);
  // 区画(プラグイン)の表。区画が自分の表を持つ(お返し帳 #382・AIのおすすめ #401・ライフプラン #493)
  setupOkaeshi(sqlite);
  setupSuggest(sqlite);
  // ライフプラン(#493)。家族の生年月と10年ごとのメモ。人間の画面だけが読む
  setupLifeplan(sqlite);
  // ブックマーク(#518)。資料のリンクを、タスクが終わった後もいつでも開ける所に置く
  setupBookmarks(sqlite);
  // もの・こと・人(#893)。暮らしの項目と、項目とタスクの結び付き・タスクにしないでやった事
  setupItems(sqlite);
  // 言葉の表(#766)。共通の表と AI ごとの表。AI の案は、人間が承認してから表に入る
  setupGlossary(sqlite);
  setupThree(sqlite);
  // 枝の地図の写し(#1923)。声の会話の AI が、人間の地図を読み書きする
  setupMind(sqlite);

  // seq(表示用の短いID T-<n>)の追加マイグレーション。既存行は挿入順で採番
  const columns = sqlite.prepare("PRAGMA table_info(tasks)").all() as { name: string }[];
  if (!columns.some((c) => c.name === "seq")) {
    sqlite.exec("ALTER TABLE tasks ADD COLUMN seq INTEGER");
  }
  sqlite.exec("UPDATE tasks SET seq = rowid WHERE seq IS NULL");

  // 検収キュー・claim用の列(v32)+担当AI(v45)
  // 繰り返し(v57)
  // AIの要約・現状(v88)
  // 写真の取り込み元(#239)
  // AIの報告(#459)
  // 手順(#666)
  // ピン留め(#705)
  // AI のモデルと effort(#1061)
  // タスクのしおり(#1122 の B)
  // 今日やるの旗(#1477)
  // 今日の現況(#1531)
  // 何のためのタスクか(#1625)
  // 毎日の物の旗(#1783)
  // 今日やるの候補(#1781)
  // 最後に動いた(#1831)
  // 「声で話す」の印(#1852)
  for (const col of ["completed_by", "reviewed_at", "reviewed_by", "claimed_by", "claimed_at", "assignee_id", "recur", "recur_from", "ai_digest", "ai_digest_at", "source_task_id", "reported_at", "reported_by", "steps", "pinned_at", "ai_model", "ai_effort", "resume_note", "resume_note_at", "resume_note_by", "today_on", "today_at", "today_note", "today_status", "today_status_at", "today_status_by", "purpose", "today_by", "today_auto", "today_prev", "today_skip", "talk", "moved_at", "moved_by", "moved_what", "voice_at"]) {
    if (!columns.some((c) => c.name === col)) {
      sqlite.exec(`ALTER TABLE tasks ADD COLUMN ${col} TEXT`);
    }
  }
  // 今日やるの番号(#1477)。旗の日・時刻は上の TEXT の列
  if (!columns.some((c) => c.name === "today_no")) {
    sqlite.exec("ALTER TABLE tasks ADD COLUMN today_no INTEGER");
  }
  sqlite.exec("CREATE INDEX IF NOT EXISTS idx_tasks_today ON tasks(today_on)");
  // 期間の印(#737)。0/1 で持つ(drizzle の boolean)
  if (!columns.some((c) => c.name === "span")) {
    sqlite.exec("ALTER TABLE tasks ADD COLUMN span INTEGER NOT NULL DEFAULT 0");
  }
  // 既存の完了済みタスクのcompleted_byを履歴(status_change→done)から復元(NULLのみ埋める冪等処理)
  sqlite.exec(`
    UPDATE tasks SET completed_by = (
      SELECT actor FROM activity_log
      WHERE activity_log.task_id = tasks.id
        AND action = 'status_change'
        AND detail LIKE '%"to":"done"%'
      ORDER BY created_at DESC, id DESC LIMIT 1
    )
    WHERE status = 'done' AND completed_by IS NULL
  `);

  // 修復migration(一度きり): かつて「過去分を既検収扱いにする」backfillが
  // 再起動のたびに再実行され、新しいAI完了まで reviewedBy='migration' で
  // 検収済みに塗りつぶしていた。誤って塗られた分を検収キューへ戻す。
  // 以後この種のbackfillはmetaフラグで一度きりを保証する
  const done = (key: string) =>
    sqlite.prepare("SELECT value FROM meta WHERE key = ?").get(key) !== undefined;
  const markDone = (key: string) =>
    sqlite
      .prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)")
      .run(key, new Date().toISOString());
  // 移行(一度きり): 他者待ちはステータスをやめ「Todo + 待ち相手」で持つ(lib/place.ts)。
  // 待ち相手の無い他者待ちは、相手が分からないことを書いて残す(消すと待ちだったことが分からない)
  if (!done("fold_waiting_ext_v99")) {
    sqlite.exec(`
      UPDATE tasks SET status = 'todo',
        waiting_for = CASE WHEN trim(coalesce(waiting_for, '')) = '' THEN '(相手の記入なし)' ELSE waiting_for END
      WHERE status = 'waiting_ext'
    `);
    markDone("fold_waiting_ext_v99");
  }
  if (!done("fix_migration_review_v39")) {
    sqlite.exec(
      "UPDATE tasks SET reviewed_at = NULL, reviewed_by = NULL WHERE reviewed_by = 'migration'"
    );
    markDone("fix_migration_review_v39");
  }
  // 修復(一度きり): claim自動解除の導入前に残った「解けない占有」を掃除する。
  // 担当が人間 or doing以外の状態で残っているclaimは表明として意味を失っている
  // 移行(一度きり): 複数AI対応前の assigneeType=ai タスクは全て現場セッションのもの
  // (現場からの報告で確認済み)。担当AIを明示して開発セッションと混ざらないようにする
  if (!done("backfill_assignee_id_v45")) {
    sqlite.exec(
      "UPDATE tasks SET assignee_id = 'claude-code:haruki' WHERE assignee_type = 'ai' AND assignee_id IS NULL"
    );
    markDone("backfill_assignee_id_v45");
  }
  if (!done("fix_release_stale_claims_v42")) {
    sqlite.exec(
      "UPDATE tasks SET claimed_by = NULL, claimed_at = NULL WHERE claimed_by IS NOT NULL AND (assignee_type = 'human' OR status NOT IN ('doing'))"
    );
    markDone("fix_release_stale_claims_v42");
  }
  // 移行(一度きり): 選ぶ前のAIの報告は、完了ではなく作業中で持つ(#459)。
  // 以前は報告で完了にし、人間が選ぶまで「未確認の完了」として扱っていた(完了の一覧・前提の解け方で完了に見えた)
  if (!done("pending_report_v459")) {
    sqlite.exec(`
      UPDATE tasks SET status = 'doing', reported_at = completed_at, reported_by = completed_by,
        completed_at = NULL, completed_by = NULL, claimed_by = NULL, claimed_at = NULL
      WHERE status IN ('done', 'archived') AND completed_by LIKE 'ai:%' AND reviewed_at IS NULL
    `);
    markDone("pending_report_v459");
  }

  // 通知の届け先ごとに、最後に届いた・断られた時刻と理由を持つ(#1122。送ったつもりで届いていない事に気付けなかった)
  const pcols = sqlite.prepare("PRAGMA table_info(push_subscriptions)").all() as { name: string }[];
  for (const col of ["last_ok_at", "last_fail_at", "last_error"]) {
    if (!pcols.some((c) => c.name === col)) sqlite.exec(`ALTER TABLE push_subscriptions ADD COLUMN ${col} TEXT`);
  }
  // 受付のチャットの話に、始めた時の決まり文と道具の一覧の印を持つ(#1160。変わったら新しい話にする)
  const ccols = sqlite.prepare("PRAGMA table_info(chat_conversations)").all() as { name: string }[];
  if (!ccols.some((c) => c.name === "prompt_hash")) sqlite.exec("ALTER TABLE chat_conversations ADD COLUMN prompt_hash TEXT");
  // 添えたファイルに、大きい物の形・長さ・場面の絵の時刻を持つ(#1794)
  const fcols = sqlite.prepare("PRAGMA table_info(task_files)").all() as { name: string }[];
  if (!fcols.some((c) => c.name === "info")) sqlite.exec("ALTER TABLE task_files ADD COLUMN info TEXT");
  // 受付の札に「直す札」(#1161)。kind=update の札は、target_task_id のタスクを changes のとおりに直す。押した時刻は applied_at
  const pcols2 = sqlite.prepare("PRAGMA table_info(chat_proposals)").all() as { name: string }[];
  if (!pcols2.some((c) => c.name === "kind")) sqlite.exec("ALTER TABLE chat_proposals ADD COLUMN kind TEXT NOT NULL DEFAULT 'create'");
  for (const col of ["target_task_id", "changes", "applied_at"]) {
    if (!pcols2.some((c) => c.name === col)) sqlite.exec(`ALTER TABLE chat_proposals ADD COLUMN ${col} TEXT`);
  }
  // 札から作るタスクに付ける写真とファイル(#1177・#1794)。人間がそれを添えた発言の id。受付が「添えた物から読んだ用事」と印を付けた札だけに入る
  if (!pcols2.some((c) => c.name === "photo_message_id")) sqlite.exec("ALTER TABLE chat_proposals ADD COLUMN photo_message_id INTEGER");
  // 秘書が自分の番(#1837。声の会話を仕切る番)で出した札。話が替わっても、答えの無い物は新しい話へ移す
  if (!pcols2.some((c) => c.name === "lead")) sqlite.exec("ALTER TABLE chat_proposals ADD COLUMN lead INTEGER NOT NULL DEFAULT 0");
  // 費用の記録に、誰が使ったかを持つ(#1261)。chat = 受付、clone = クローン。月の上限は両方を合わせて数える
  const ucols = sqlite.prepare("PRAGMA table_info(chat_usage)").all() as { name: string }[];
  if (!ucols.some((c) => c.name === "source")) sqlite.exec("ALTER TABLE chat_usage ADD COLUMN source TEXT NOT NULL DEFAULT 'chat'");
  // 日の注記を期間で持つ(旅行・出張など)。end_date が無ければ1日だけ、numbered=1 なら「n日目」を付ける
  const dcols = sqlite.prepare("PRAGMA table_info(day_notes)").all() as { name: string }[];
  if (!dcols.some((c) => c.name === "end_date")) sqlite.exec("ALTER TABLE day_notes ADD COLUMN end_date TEXT");
  if (!dcols.some((c) => c.name === "numbered")) sqlite.exec("ALTER TABLE day_notes ADD COLUMN numbered INTEGER NOT NULL DEFAULT 0");
  // 質問の前の置き場(他者待ちに質問しても、回答後に元の置き場と待ち相手へ戻すため。v65)
  const qcols = sqlite.prepare("PRAGMA table_info(questions)").all() as { name: string }[];
  for (const col of ["prev_status", "prev_waiting_for", "prev_claimed_by"]) {
    if (!qcols.some((c) => c.name === col)) sqlite.exec(`ALTER TABLE questions ADD COLUMN ${col} TEXT`);
  }
  // 質問に添えた型(#807)。リファレンスの型の id と、なぜ効くかの1行
  if (!qcols.some((c) => c.name === "pattern_id")) sqlite.exec("ALTER TABLE questions ADD COLUMN pattern_id INTEGER");
  if (!qcols.some((c) => c.name === "pattern_note")) sqlite.exec("ALTER TABLE questions ADD COLUMN pattern_note TEXT");
  // 質問の AI の案(#1338)。勧める選択肢の文と、なぜ勧めるかの1行
  for (const col of ["ai_pick", "ai_pick_reason"]) {
    if (!qcols.some((c) => c.name === col)) sqlite.exec(`ALTER TABLE questions ADD COLUMN ${col} TEXT`);
  }
  // 質問の「本人だけ」(#1336)。クローンと秘書長が答えない質問。聞く AI が印を付ける
  if (!qcols.some((c) => c.name === "human_only")) sqlite.exec("ALTER TABLE questions ADD COLUMN human_only INTEGER NOT NULL DEFAULT 0");
  // 次の日にやる物を選ぶ質問(#1834)。選んだタスクを、次の朝、今日やるに入れる
  if (!qcols.some((c) => c.name === "next_day")) sqlite.exec("ALTER TABLE questions ADD COLUMN next_day INTEGER NOT NULL DEFAULT 0");
  // クローンの決まりの出どころ(#1336)。clone = クローンが出した案。chat・answer・judgment・reply は人間が自分で言った事。
  // source_id は元の札(chat・judgment は chat_proposals の番号)か、秘書長の質問(answer は clone_asks の番号)か、
  // 下書き(reply は clone_drafts の番号。#1439)
  const ncols = sqlite.prepare("PRAGMA table_info(clone_notes)").all() as { name: string }[];
  if (!ncols.some((c) => c.name === "source")) sqlite.exec("ALTER TABLE clone_notes ADD COLUMN source TEXT NOT NULL DEFAULT 'clone'");
  if (!ncols.some((c) => c.name === "source_id")) sqlite.exec("ALTER TABLE clone_notes ADD COLUMN source_id INTEGER");
  // クローンの答えに、人間が「違う」を押した時刻(#1336)。押すと、その種類を任せるのをやめる
  const acols = sqlite.prepare("PRAGMA table_info(clone_answers)").all() as { name: string }[];
  if (!acols.some((c) => c.name === "wrong_at")) sqlite.exec("ALTER TABLE clone_answers ADD COLUMN wrong_at TEXT");
  // 秘書を1人にまとめる(#1371)。表を見直す回の「今週わかった事」(JSON の配列)と、質問の回で秘書が「今はこれで十分」と言ったか(1・0)
  const rcols = sqlite.prepare("PRAGMA table_info(clone_runs)").all() as { name: string }[];
  if (!rcols.some((c) => c.name === "learned")) sqlite.exec("ALTER TABLE clone_runs ADD COLUMN learned TEXT");
  if (!rcols.some((c) => c.name === "satisfied")) sqlite.exec("ALTER TABLE clone_runs ADD COLUMN satisfied INTEGER");
  // 下書きと違う返事に、人間が添えた一言の訳(#1439)と、その訳から作った決まり(clone_notes の番号。出どころは reply)
  const dcols2 = sqlite.prepare("PRAGMA table_info(clone_drafts)").all() as { name: string }[];
  if (!dcols2.some((c) => c.name === "human_reason")) sqlite.exec("ALTER TABLE clone_drafts ADD COLUMN human_reason TEXT");
  if (!dcols2.some((c) => c.name === "reason_note_id")) sqlite.exec("ALTER TABLE clone_drafts ADD COLUMN reason_note_id INTEGER");
  // 頼み事の、画面の写しの印(#1826)
  const ficols = sqlite.prepare("PRAGMA table_info(favor_items)").all() as { name: string }[];
  if (!ficols.some((c) => c.name === "screen")) sqlite.exec("ALTER TABLE favor_items ADD COLUMN screen INTEGER NOT NULL DEFAULT 0");
  // 頼み事を、いつやるか・手順まで付けてタスクにする(#1826)
  const fvcols = sqlite.prepare("PRAGMA table_info(favors)").all() as { name: string }[];
  for (const [name, type] of [
    ["day", "TEXT"],
    ["part", "TEXT NOT NULL DEFAULT ''"],
    ["why", "TEXT NOT NULL DEFAULT ''"],
    ["steps", "TEXT NOT NULL DEFAULT '[]'"],
    ["asked_at", "TEXT"],
    ["made", "INTEGER NOT NULL DEFAULT 0"],
    ["held", "INTEGER NOT NULL DEFAULT 0"],
  ]) {
    if (!fvcols.some((c) => c.name === name)) sqlite.exec(`ALTER TABLE favors ADD COLUMN ${name} ${type}`);
  }
  // 話の要約(#1825)
  const ltcols = sqlite.prepare("PRAGMA table_info(live_talks)").all() as { name: string }[];
  for (const name of ["about", "last_at", "told_at", "led_at", "led"]) if (!ltcols.some((c) => c.name === name)) sqlite.exec(`ALTER TABLE live_talks ADD COLUMN ${name} TEXT`);
  // 今の詰まりを秘書が選ぶ(#1754)。誰が決めたかと、選んだ訳の1行
  const bcols = sqlite.prepare("PRAGMA table_info(chief_bottlenecks)").all() as { name: string }[];
  if (!bcols.some((c) => c.name === "set_by")) sqlite.exec("ALTER TABLE chief_bottlenecks ADD COLUMN set_by TEXT NOT NULL DEFAULT 'human'");
  if (!bcols.some((c) => c.name === "why")) sqlite.exec("ALTER TABLE chief_bottlenecks ADD COLUMN why TEXT");
  // 秘書が AI に頼む下ごしらえ(#1759)。kind は stall(止まった訳を聞く)か prep(下ごしらえ)。decision は、選ぶだけの形か最初の一歩(JSON)
  const cscols = sqlite.prepare("PRAGMA table_info(chief_consults)").all() as { name: string }[];
  if (!cscols.some((c) => c.name === "kind")) sqlite.exec("ALTER TABLE chief_consults ADD COLUMN kind TEXT NOT NULL DEFAULT 'stall'");
  if (!cscols.some((c) => c.name === "decision")) sqlite.exec("ALTER TABLE chief_consults ADD COLUMN decision TEXT");
  // 計画の名前(#1501)。計画カードとテーマのページに出す名前。段の題名の【名前】は変えない
  const pncols = sqlite.prepare("PRAGMA table_info(plan_notes)").all() as { name: string }[];
  if (!pncols.some((c) => c.name === "name")) sqlite.exec("ALTER TABLE plan_notes ADD COLUMN name TEXT NOT NULL DEFAULT ''");
  // 移行(一度きり): 定型記録のコメントに種類(kind)を付ける。
  // 以前は絵文字の接頭辞で見分けていたため、人間が 📅 で始めた指示まで定型記録と誤判定していた
  if (!done("comment_kind_v65")) {
    const notes = [
      "📅 週次レビューで%",
      "📅 予定を動かしたため%",
      "📣 週次レビューで%",
      "📝 週次レビューで%",
      "🔓 %",
    ];
    for (const pattern of notes) {
      sqlite
        .prepare(
          "UPDATE activity_log SET detail = json_set(detail, '$.kind', 'note') WHERE action = 'comment' AND json_valid(detail) AND json_extract(detail, '$.text') LIKE ?"
        )
        .run(pattern);
    }
    const kinds: [string, string][] = [
      ["💬 回答: (取り下げ)%", "withdraw"],
      ["🔙 差し戻し:%", "reject"],
      ["✅ 完了報告%", "report"],
    ];
    for (const [pattern, kind] of kinds) {
      sqlite
        .prepare(
          "UPDATE activity_log SET detail = json_set(detail, '$.kind', ?) WHERE action = 'comment' AND json_valid(detail) AND json_extract(detail, '$.text') LIKE ?"
        )
        .run(kind, pattern);
    }
    sqlite
      .prepare(
        "UPDATE activity_log SET detail = json_set(detail, '$.kind', 'answer') WHERE action = 'comment' AND json_valid(detail) AND json_extract(detail, '$.text') LIKE '💬 回答:%' AND json_extract(detail, '$.kind') IS NULL"
      )
      .run();
    markDone("comment_kind_v65");
  }
  // 移行(一度きり): 「自分でやる」と答えた後も AI 担当のまま残ったタスクを、人間担当に戻す(#364)。
  // 台帳が回答で担当を戻すようになる前の回答(#363 など)。最新の回答が「自分でやる」で、その後に人間が担当を変えていない物だけ
  if (!done("take_back_answers_v364")) {
    const rows = sqlite
      .prepare(
        `SELECT t.id, q.answer, q.options, q.answered_at FROM tasks t JOIN questions q ON q.task_id = t.id
         WHERE t.assignee_type = 'ai' AND t.status NOT IN ('done', 'archived', 'waiting')
           AND q.answered_by = 'human' AND q.answer IS NOT NULL
           AND q.answered_at = (SELECT MAX(answered_at) FROM questions WHERE task_id = t.id)`
      )
      .all() as { id: string; answer: string; options: string | null; answered_at: string }[];
    const now = new Date().toISOString();
    for (const r of rows) {
      let options: string[] = [];
      try {
        const v = JSON.parse(r.options ?? "null");
        if (Array.isArray(v)) options = v.filter((o): o is string => typeof o === "string");
      } catch {}
      if (!takesBackWithOptions(options, r.answer)) continue;
      const changedLater = sqlite
        .prepare("SELECT 1 FROM activity_log WHERE task_id = ? AND actor = 'human' AND action = 'update' AND created_at > ? AND detail LIKE '%assignee%'")
        .get(r.id, r.answered_at);
      if (changedLater) continue;
      sqlite
        .prepare(
          "UPDATE tasks SET assignee_type = 'human', assignee_id = NULL, claimed_by = NULL, claimed_at = NULL, status = CASE WHEN status = 'doing' THEN 'todo' ELSE status END, updated_at = ?, updated_by = 'system' WHERE id = ?"
        )
        .run(now, r.id);
      sqlite
        .prepare("INSERT INTO activity_log (task_id, actor, action, detail, created_at) VALUES (?, 'system', 'update', ?, ?)")
        .run(r.id, JSON.stringify({ assigneeType: "human", assigneeId: null, reason: "take_back_v364" }), now);
    }
    markDone("take_back_answers_v364");
  }
  // 移行(一度きり): 「最後に動いた」(#1831)を、履歴から埋める。履歴の無い古いタスクは、作った時刻にする
  if (!done("moved_v1831")) {
    const last = new Map<string, Moved>();
    const logs = sqlite.prepare("SELECT task_id, actor, action, detail, created_at FROM activity_log ORDER BY created_at, id").iterate() as IterableIterator<{ task_id: string; actor: string; action: string; detail: string | null; created_at: string }>;
    for (const l of logs) {
      const next = nextMoved(last.get(l.task_id) ?? null, { actor: l.actor, action: l.action, detail: readDetail(l.detail), at: l.created_at });
      if (next) last.set(l.task_id, next);
    }
    const put = sqlite.prepare("UPDATE tasks SET moved_at = ?, moved_by = ?, moved_what = ? WHERE id = ?");
    sqlite.transaction(() => {
      for (const [id, m] of last) put.run(m.at, m.by, m.what, id);
      sqlite.exec("UPDATE tasks SET moved_at = created_at, moved_by = created_by, moved_what = '作成' WHERE moved_at IS NULL");
      markDone("moved_v1831");
    })();
  }
  // 移行(一度きり): 秘書の直す札から足した前のコメントに、書いた人の印を付ける(#1838)
  if (!done("pen_v1838")) {
    sqlite.transaction(() => {
      penOldComments(sqlite);
      markDone("pen_v1838");
    })();
  }

  return drizzle(sqlite, { schema });
}

/**
 * 秘書の直す札から足した、前のコメントに印を付ける(#1838)。付けた件数を返す。
 * 札とコメントは1つの書き込みで残るので、押した時刻の前後5秒に、同じ文の人間のコメントが1つだけある物に限る(確実な物だけ)
 */
export function penOldComments(sqlite: Database.Database): number {
  const cards = sqlite
    .prepare("SELECT description, applied_at FROM chat_proposals WHERE kind = 'update' AND applied_at IS NOT NULL AND TRIM(COALESCE(description, '')) <> ''")
    .all() as { description: string; applied_at: string }[];
  const near = sqlite.prepare(
    `SELECT id FROM activity_log WHERE action = 'comment' AND actor = 'human' AND created_at BETWEEN ? AND ? AND json_valid(detail)
       AND json_extract(detail, '$.kind') IS NULL AND json_extract(detail, '$.text') = ?`
  );
  const mark = sqlite.prepare("UPDATE activity_log SET detail = json_set(detail, '$.pen', ?) WHERE id = ?");
  let n = 0;
  for (const c of cards) {
    const at = Date.parse(c.applied_at);
    if (!Number.isFinite(at)) continue;
    const hit = near.all(new Date(at - 5000).toISOString(), new Date(at + 5000).toISOString(), c.description.trim()) as { id: number }[];
    if (hit.length === 1) n += mark.run(SECRETARY_PEN, hit[0].id).changes;
  }
  return n;
}

/**
 * データベースの空きが多ければ詰める(#457)。写真などを消しても、空いた頁はファイルの中に残り、ファイルは縮まない。
 * 空きが2割以上かつ 2MB 以上の時だけ VACUUM する(中身は変えない)。毎時の作業(lib/reminderJob.ts)から呼ぶ。
 * 詰めた時は前後の大きさ(バイト)を返す
 */
export function compactIfSparse(minFree = 2 * 1024 * 1024, minRatio = 0.2): { before: number; after: number } | null {
  const db = getDb();
  const pragma = (name: string) => Object.values(db.get<Record<string, number>>(sql.raw(`PRAGMA ${name}`)) ?? {})[0] ?? 0;
  const size = () => {
    const pages = pragma("page_count");
    const free = pragma("freelist_count");
    const pageSize = pragma("page_size");
    return { bytes: pages * pageSize, free: free * pageSize, ratio: pages ? free / pages : 0 };
  };
  const before = size();
  if (before.free < minFree || before.ratio < minRatio) return null;
  db.run(sql`VACUUM`);
  // VACUUM は全頁を WAL に書くので、書き戻して WAL も縮める
  db.run(sql`PRAGMA wal_checkpoint(TRUNCATE)`);
  return { before: before.bytes, after: size().bytes };
}

/**
 * 止める時に、開いていれば閉じる(#1500。lib/shutdown.ts が呼ぶ)。閉じると WAL を本体へ書き戻す。
 * 閉じた後に getDb を呼ぶと、開き直す
 */
export function closeDb(): void {
  const db = globalForDb.__todoDb;
  if (!db) return;
  globalForDb.__todoDb = undefined;
  db.$client.close();
}

export function getDb(): DB {
  if (!globalForDb.__todoDb) {
    globalForDb.__todoDb = createDb();
  }
  return globalForDb.__todoDb;
}
