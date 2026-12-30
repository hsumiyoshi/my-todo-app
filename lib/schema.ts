import { blob, sqliteTable, text, integer, real } from "drizzle-orm/sqlite-core";
import type { FileKind } from "./fileRules";

export const tasks = sqliteTable("tasks", {
  id: text("id").primaryKey(),
  seq: integer("seq"),
  title: text("title").notNull(),
  description: text("description"),
  status: text("status").notNull().default("inbox"),
  dueDate: text("due_date"),
  scheduledDate: text("scheduled_date"),
  timeBlockStart: text("time_block_start"),
  timeBlockEnd: text("time_block_end"),
  estimateMin: integer("estimate_min"),
  actualMin: integer("actual_min"),
  project: text("project"),
  tags: text("tags"),
  priority: integer("priority"),
  parentId: text("parent_id"),
  acceptance: text("acceptance"),
  links: text("links"),
  assigneeType: text("assignee_type").notNull().default("human"),
  /** 担当AIの識別子(例 "claude-code:haruki")。NULL=どのAIでも拾える共有プール */
  assigneeId: text("assignee_id"),
  waitingFor: text("waiting_for"),
  sortOrder: real("sort_order"),
  createdBy: text("created_by").notNull(),
  updatedBy: text("updated_by").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  completedAt: text("completed_at"),
  /** 完了操作を行ったactor(検収キューでAI完了を抽出するため) */
  completedBy: text("completed_by"),
  /** 検収(人間によるAI完了の承認)の記録 */
  reviewedAt: text("reviewed_at"),
  reviewedBy: text("reviewed_by"),
  /** AIの報告(#459)。報告しても作業中のままにし、人間が「完了にする」を選ぶと完了になる。報告待ち = 作業中 + この欄あり */
  reportedAt: text("reported_at"),
  reportedBy: text("reported_by"),
  /** AIセッションの作業占有(二重着手防止)。24hで自動失効 */
  claimedBy: text("claimed_by"),
  claimedAt: text("claimed_at"),
  /** 繰り返し: day / weekday / week / month / <N>d / <N>w / <N>m。完了すると次回分を作る */
  recur: text("recur"),
  /** 繰り返しで作られたタスクの元タスクID(二重生成の防止) */
  recurFrom: text("recur_from"),
  /** AIが保つ要約・現状(最大3行)。人間の題名・説明とは別に持ち、一覧には1行目を出す */
  aiDigest: text("ai_digest"),
  aiDigestAt: text("ai_digest_at"),
  /** タスクのしおり(#1122 の B): 「次にやる事」の1行と、書いた時刻・書いた人(human か ai:…) */
  resumeNote: text("resume_note"),
  resumeNoteAt: text("resume_note_at"),
  resumeNoteBy: text("resume_note_by"),
  /** 最後に動いた(#1831)。人間か AI が中身を変えた時刻・だれが・何を。決まりは lib/moved.ts。自動の処理では変えない */
  movedAt: text("moved_at"),
  movedBy: text("moved_by"),
  movedWhat: text("moved_what"),
  /** 写真の取り込み(#239)から作ったタスクの、元の取り込みのタスクID */
  sourceTaskId: text("source_task_id"),
  /** 手順(#666)。人間がやる動作を、やる順に並べた JSON の配列。無い時は NULL。AI が人間に渡すタスクには必ず書く(lib/stepRules.ts) */
  steps: text("steps"),
  /** ピン留め(#705)。人間が一時の作業台に置いた時刻。完了・Archive の間は効かない(開き直すと戻る)。付け外しは人間だけ(lib/pins.ts) */
  pinnedAt: text("pinned_at"),
  /** 「声で話す」の印を付けた時刻(#1852)。効くのは、今の質問か報告が返事を待つ間だけ(lib/voiceMark.ts) */
  voiceAt: text("voice_at"),
  /**
   * 今日やる(#1477)。旗を付けた日(朝4時で区切る)・付けた時刻・その日の番号(押した順に 1, 2, 3…)。
   * 前の日の旗は、読む時に無い物として扱う。付け外しは人間だけ(lib/todayMark.ts)
   */
  todayOn: text("today_on"),
  todayAt: text("today_at"),
  todayNo: integer("today_no"),
  /** 旗を付けた者(#1783)。auto は、毎日の物に自動で立てた旗。人間が付けた旗は human(前からの旗は空) */
  todayBy: text("today_by"),
  /** 自動で旗を立てた日か、人間が旗を外した日(#1783)。その日は、自動で立てない(lib/dailyMark.ts) */
  todayAuto: text("today_auto"),
  /** 旗を付け直す前の、前の旗の日(#1781)。今日の旗を外すと、ここへ戻す(前に決めて残った物として、候補に戻る) */
  todayPrev: text("today_prev"),
  /** 今日やるの候補(#1781)で「きょうは出さない」を押した日。その日は候補に出さない(lib/todayCands.ts) */
  todaySkip: text("today_skip"),
  /** 今日やりたい事(#1478)。今日やるの物に人間が書く一言。旗の日だけ効く(前の日の物は読む時に無い物として扱う) */
  todayNote: text("today_note"),
  /**
   * 今日の現況(#1531)。今日やるの物の「今どこまで進んだか」の1行。人間・各 AI・秘書が書き、書くたびに上書きする。
   * 書いた人(actor)と時刻を持つ。今日の旗が付いていて、今日書いた物だけが効く(朝4時に消える。lib/todayMarkRules.ts)
   */
  todayStatus: text("today_status"),
  todayStatusAt: text("today_status_at"),
  todayStatusBy: text("today_status_by"),
  /** 完了した後のやり取り(#1816)の控え(JSON)。話をしている間だけある。完了に戻す時に、元の完了の記録へ戻す(lib/talk.ts) */
  talk: text("talk"),
  /** 何のためのタスクか(#1625)。AI が報告・質問と一緒に書く1行。計画の「目的」があれば、画面はそちらを先に出す(lib/purpose.ts) */
  purpose: text("purpose"),
  /**
   * 期間の印(#737)。予定日を始まり、締切を終わりとする、日をまたぐタスク(2週間の取り組み・会議の期間など)。
   * 期間の間は、毎日の持ち越しに出さず、ホームの「期間中」に1行だけ出す(lib/span.ts)
   */
  span: integer("span", { mode: "boolean" }).notNull().default(false),
  /**
   * AI のモデルと effort(#1061)。人間がタスクを頼む時に決める。無い時は NULL(受けた AI の設定のまま)。
   * 欄があるタスクを受けた AI は、作業用の子の会話をその設定で立てる(lib/aiRun.ts)
   */
  aiModel: text("ai_model"),
  aiEffort: text("ai_effort"),
});

export const activityLog = sqliteTable("activity_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  taskId: text("task_id").notNull(),
  actor: text("actor").notNull(),
  action: text("action").notNull(),
  detail: text("detail"),
  createdAt: text("created_at").notNull(),
});

/** タスクの依存関係。taskId は dependsOn が終わる(Done)まで着手できない */
export const taskDeps = sqliteTable("task_deps", {
  taskId: text("task_id").notNull(),
  dependsOn: text("depends_on").notNull(),
  createdAt: text("created_at").notNull(),
  createdBy: text("created_by").notNull(),
});

/** タスクに付けた写真(#239)。スマホで縮めてから送るので、1枚あたり数百KB。表の中に持ち、バックアップを1ファイルに保つ */
export const attachments = sqliteTable("attachments", {
  id: text("id").primaryKey(),
  taskId: text("task_id").notNull(),
  /** 何枚目か(1始まり) */
  position: integer("position").notNull(),
  mime: text("mime").notNull(),
  width: integer("width"),
  height: integer("height"),
  bytes: integer("bytes").notNull(),
  data: blob("data", { mode: "buffer" }).notNull(),
  createdAt: text("created_at").notNull(),
  createdBy: text("created_by").notNull(),
});

/**
 * タスクに添えたファイル(#1794)。番号(position)は写真とは別に、タスクごとに1から振る。
 * PDF と文字のファイルは、中身を data に持つ。大きい物(zip・動画・音声・Office)は data を空にし、中身はディスクに置く(lib/fileStore.ts)。
 * info は大きい物だけが持つ JSON(形の名前・長さ・場面の絵の時刻)
 */
export const taskFiles = sqliteTable("task_files", {
  id: text("id").primaryKey(),
  taskId: text("task_id").notNull(),
  position: integer("position").notNull(),
  name: text("name").notNull(),
  kind: text("kind").$type<FileKind>().notNull(),
  bytes: integer("bytes").notNull(),
  createdAt: text("created_at").notNull(),
  createdBy: text("created_by").notNull(),
  info: text("info"),
  data: blob("data", { mode: "buffer" }).notNull(),
});

/** 日付の注記(その日がどういう日か)。yearly は毎年の同じ月日に出す */
export const dayNotes = sqliteTable("day_notes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  date: text("date").notNull(),
  label: text("label").notNull(),
  yearly: integer("yearly").notNull().default(0),
  /** 期間の注記の最後の日(旅行・出張など)。無ければ date の1日だけ */
  endDate: text("end_date"),
  /** 1 なら各日に「n日目」を付ける */
  numbered: integer("numbered").notNull().default(0),
  createdAt: text("created_at").notNull(),
  createdBy: text("created_by").notNull(),
});

/** 逆引きリファレンスの型(場面ごと)。正はこの表(事業側のファイルは廃止した) */
export const referenceItems = sqliteTable("reference_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  scene: integer("scene").notNull(),
  sceneTitle: text("scene_title").notNull(),
  sceneWhen: text("scene_when"),
  pattern: text("pattern").notNull(),
  note: text("note").notNull(),
  source: text("source"),
  sourceUrl: text("source_url"),
  sort: integer("sort").notNull(),
});

/** 型を当てた記録 */
export const referenceUses = sqliteTable("reference_uses", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  scene: integer("scene").notNull(),
  pattern: text("pattern").notNull(),
  taskId: text("task_id"),
  createdAt: text("created_at").notNull(),
  createdBy: text("created_by").notNull(),
});

/** AIから人間への構造化された質問(判断要求) */
export const questions = sqliteTable("questions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  taskId: text("task_id").notNull(),
  askedBy: text("asked_by").notNull(),
  text: text("text").notNull(),
  /** 選択肢(JSON配列)。空なら自由記述 */
  options: text("options"),
  answer: text("answer"),
  answeredBy: text("answered_by"),
  answeredAt: text("answered_at"),
  createdAt: text("created_at").notNull(),
  /** 質問した時点の置き場と待ち相手(他者待ちだった時だけ記録し、回答後に戻す) */
  prevStatus: text("prev_status"),
  prevWaitingFor: text("prev_waiting_for"),
  /** 質問した時点で質問者が占有していたら、その質問者(回答・取り下げで作業中へ戻す時に占有も戻す) */
  prevClaimedBy: text("prev_claimed_by"),
  /** 質問に添えた型(#807)。リファレンスの型(reference_items)の id と、AI が書いた「なぜ今この型が効くか」の1行 */
  patternId: integer("pattern_id"),
  patternNote: text("pattern_note"),
  /** AI の案(#1338)。質問した AI が勧める選択肢(選択肢の文そのまま)と、なぜ勧めるかの1行 */
  aiPick: text("ai_pick"),
  aiPickReason: text("ai_pick_reason"),
  /**
   * 本人だけ(#1336)。お金・外に出す・家族・決まりそのもの・売買・本線の向き・健康・アカウントの安全の質問に、聞く AI が付ける。
   * クローンと秘書長は答えず、下書きも作らない(lib/clone/guard.ts)
   */
  humanOnly: integer("human_only", { mode: "boolean" }).notNull().default(false),
  /** 次の日にやる物を選ぶ質問(#1834)。人間が選んだ選択肢の #番号 のタスクを、次の朝、今日やるに入れる(lib/nextDay.ts) */
  nextDay: integer("next_day", { mode: "boolean" }).notNull().default(false),
});

/** Web Push の購読(ブラウザごとに1行) */
export const pushSubscriptions = sqliteTable("push_subscriptions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  endpoint: text("endpoint").notNull().unique(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  createdAt: text("created_at").notNull(),
  /** 最後に届けられた時刻・最後に断られた時刻と、その理由(#1122。届いているかを「守り」の画面で見る) */
  lastOkAt: text("last_ok_at"),
  lastFailAt: text("last_fail_at"),
  lastError: text("last_error"),
});

/** 通知の送信記録(同じ通知を1日に何度も送らないための台帳) */
export const notificationLog = sqliteTable("notification_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  kind: text("kind").notNull(),
  taskId: text("task_id"),
  sentOn: text("sent_on").notNull(),
  createdAt: text("created_at").notNull(),
});

export type TaskRow = typeof tasks.$inferSelect;
export type ActivityRow = typeof activityLog.$inferSelect;
export type PushSubscriptionRow = typeof pushSubscriptions.$inferSelect;
export type QuestionRow = typeof questions.$inferSelect;

export const TASK_STATUSES = [
  "inbox",
  "backlog",
  "todo",
  "doing",
  "done",
  "waiting",
  "waiting_ext",
  "archived",
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const OPEN_STATUSES: TaskStatus[] = [
  "inbox",
  "backlog",
  "todo",
  "doing",
  "waiting",
  "waiting_ext",
];
