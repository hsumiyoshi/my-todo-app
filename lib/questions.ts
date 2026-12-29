import { and, asc, desc, eq, isNull, notInArray, sql } from "drizzle-orm";
import { getDb } from "./db";
import { questions, referenceItems, tasks, type QuestionRow } from "./schema";
import {
  addComment,
  assertText,
  archivesTask,
  ambiguousArchiveOption,
  ambiguousTakeBackOption,
  endWaitOnPrereqs,
  ARCHIVE_OPTION,
  ARCHIVE_WITHDRAWN,
  TAKE_BACK_OPTION,
  TAKE_BACK_WITHDRAWN,
  takesBackTask,
  humanTookOver,
  lastDoingBy,
  RECORD_MAX,
  updateTask,
  ValidationError,
  type Task,
  toApi,
} from "./tasks";
import { notifyHuman } from "./pushQueue";
import { pickAnswerTarget } from "./answerTarget";
import { aiDisplayName, aiFamilyRoot, getAiAliases } from "./aliases";
import type { Actor } from "./auth";
import { placeOf } from "./place";
import { raiseNextDay } from "./nextDay";
import { optionSeq } from "./nextDayRules";
import { readTalk, talkPutBack } from "./talk";
import { isReportPending, reportedByMine } from "./transitions";
import { CLONE_ACTOR, kindEnabled, kindKey, resolveQuestionDraft } from "./clone/outcome";
import { draftsSoon } from "./clone/soon";
import { cloneAnswerRefusal } from "./clone/guard";
import { parsePurpose } from "./reportDecisions";
import { QUOTE_MAX, quoteQuestion, type AskedFull } from "./questionQuote";

// 「Archive する」の判定は、回答済みの欄でも使うので lib/tasks.ts に置く
export { ARCHIVE_OPTION, archivesTask, isArchiveAnswer } from "./tasks";

/**
 * 質問に添えた型(#807)。AI が、その質問に効くリファレンスの型を1つ選び、なぜ今効くかを1行で添える。
 * 節目にいつも同じ型を並べる形は素通りされていた(人間が選んだ「C」)。画面は型の名前・場面へのリンク・AI の1行を出す
 */
export interface QuestionHint {
  id: number;
  scene: number;
  sceneTitle: string;
  pattern: string;
  /** AI が書いた「なぜ今この型が効くか」 */
  note: string;
}

export interface ApiQuestion extends Omit<QuestionRow, "options"> {
  options: string[];
  taskSeq?: number | null;
  taskTitle?: string | null;
  /** 添えた型。型が後から消された時は付かない */
  hint?: QuestionHint;
  /** AI の案(#1338)が付いた質問に、答えが付いた後だけ。答えが AI の案と同じなら true */
  aiPickHit?: boolean;
}

/** 添えた型の1行の上限(質問の札の中で1行に収める) */
export const PATTERN_NOTE_MAX = 80;

/** AI の案(#1338)の訳の上限(質問の札の中で1行に収める) */
export const AI_PICK_REASON_MAX = 120;

/**
 * 答えが選択肢 option と同じか。書いて答える選択肢(#707)は、1行目が選択肢・2行目から書いた文なので、1行目で比べる。
 * 答えは前後の空白を除いて残るので、選択肢も除いて比べる
 */
export function answerIsOption(answer: string, option: string): boolean {
  const o = option.trim();
  return answer === o || answer.startsWith(`${o}\n`);
}

/**
 * AI の案(#1338)を確かめる。付けない時は両方 null。
 * 案だけ・訳だけの物は断る(片方だけでは、人間が押す時の材料にならない)。
 * 案は選択肢の文そのままで受け取り、番号では受けない(1から数えるか0から数えるかを、AI が取り違えないように)
 */
function aiPickOf(
  options: string[] | undefined,
  hint: { recommended?: unknown; recommendedReason?: unknown } | undefined
): { aiPick: string | null; aiPickReason: string | null } {
  const raw = hint?.recommended;
  const pick = typeof raw === "string" ? raw.trim() : raw;
  const reason = typeof hint?.recommendedReason === "string" ? hint.recommendedReason.trim() : "";
  if ((pick === undefined || pick === null || pick === "") && !reason) return { aiPick: null, aiPickReason: null };
  if (typeof pick !== "string" || !pick) {
    throw new ValidationError("recommended には、勧める選択肢の文を、options の1つと同じに書いてください(番号ではなく文で)");
  }
  if (!options || options.length === 0) {
    throw new ValidationError("AI の案(recommended)は、選択肢(options)のある質問にだけ付けられます");
  }
  const option = options.find((o) => o.trim() === pick);
  if (option === undefined) {
    throw new ValidationError(`recommended「${pick}」が options にありません。options の1つと同じ文で書いてください`);
  }
  if (!reason) throw new ValidationError("recommended_reason に、なぜその選択肢を勧めるかを1行で書いてください");
  if (reason.length > AI_PICK_REASON_MAX || /\n/.test(reason)) {
    throw new ValidationError(`recommended_reason は、改行なしの${AI_PICK_REASON_MAX}字までにしてください`);
  }
  return { aiPick: option, aiPickReason: reason };
}

/**
 * 本人だけ(#1336)の印を確かめる。付けない時は false。真偽の値だけを受ける(文字の "true" などは断る)。
 * 本人だけの質問には、クローンと秘書長が答えず、下書きも作らない
 */
function humanOnlyOf(hint: { humanOnly?: unknown } | undefined): boolean {
  const v = hint?.humanOnly;
  if (v === undefined || v === null) return false;
  if (typeof v !== "boolean") throw new ValidationError("human_only は true か false で送ってください");
  return v;
}

/**
 * 次の日にやる物を選ぶ質問(#1834)か。付けない時は false。
 * #番号 の付いた選択肢が1つも無い物は断る(選んでも、何も今日やるに入らない)
 */
function nextDayOf(options: string[] | undefined, hint: { nextDay?: unknown } | undefined): boolean {
  const v = hint?.nextDay;
  if (v === undefined || v === null || v === false) return false;
  if (v !== true) throw new ValidationError("next_day は true か false で送ってください");
  if (!options?.some((o) => optionSeq(o) !== null)) {
    throw new ValidationError("next_day を付ける質問は、選択肢(options)に、タスクの番号を「#123」の形で入れてください(例「見出しを決める(#123・5分)」)。番号の無い選択肢が混ざるのは構いません");
  }
  return true;
}

function hintOf(row: QuestionRow): QuestionHint | undefined {
  if (row.patternId == null || !row.patternNote) return undefined;
  const r = getDb().select().from(referenceItems).where(eq(referenceItems.id, row.patternId)).get();
  if (!r) return undefined;
  return { id: r.id, scene: r.scene, sceneTitle: r.sceneTitle, pattern: r.pattern, note: row.patternNote };
}

/** 添える型を確かめる。添えない時は両方 null。型の id だけ・1行だけの物は断る(片方だけでは画面に出せない) */
function patternOf(hint: { patternId?: unknown; patternNote?: unknown } | undefined): { patternId: number | null; patternNote: string | null } {
  const note = typeof hint?.patternNote === "string" ? hint.patternNote.trim() : "";
  if (hint?.patternId == null && !note) return { patternId: null, patternNote: null };
  if (!Number.isInteger(hint?.patternId)) {
    throw new ValidationError("pattern_id は、リファレンスの型の id(get_reference の items[].id)で送ってください");
  }
  if (!note) throw new ValidationError("pattern_note に、なぜ今この型が効くかを1行で書いてください");
  if (note.length > PATTERN_NOTE_MAX || /\n/.test(note)) {
    throw new ValidationError(`pattern_note は、改行なしの${PATTERN_NOTE_MAX}字までにしてください`);
  }
  const id = hint!.patternId as number;
  if (!getDb().select({ id: referenceItems.id }).from(referenceItems).where(eq(referenceItems.id, id)).get()) {
    throw new ValidationError(`pattern_id ${id} の型はありません。get_reference で今の型を読んでください`);
  }
  return { patternId: id, patternNote: note };
}

function toApiQuestion(row: QuestionRow, task?: { seq: number | null; title: string }): ApiQuestion {
  let options: string[] = [];
  try {
    const parsed = JSON.parse(row.options ?? "[]");
    if (Array.isArray(parsed)) options = parsed.map(String);
  } catch {
    // 壊れた選択肢は自由記述扱い
  }
  const hint = hintOf(row);
  // AI の案が当たったか(#1338)。答えが付いた後だけ出す(クローンが差を学ぶ・各AIが当たり外れを数える)
  const pickHit = row.aiPick && row.answer != null ? { aiPickHit: answerIsOption(row.answer, row.aiPick) } : {};
  return { ...row, options, taskSeq: task?.seq, taskTitle: task?.title, ...(hint ? { hint } : {}), ...pickHit };
}

/** 通知に出す質問者の名前。呼び名(事業AI など)があればそれ、無ければ「AI <名前>」 */
function askerLabel(actor: Actor): string {
  return aiDisplayName(actor.replace(/^ai:/, ""), getAiAliases());
}

/**
 * AIからの判断要求を発行する。タスクは自動で「判断待ち」になり、
 * 回答が付くと自動でTodoへ戻る(次のセッションが拾って再開できる)。
 */
export function askQuestion(
  taskId: string,
  text: string,
  options: string[] | undefined,
  actor: Actor,
  /**
   * 質問に効く型(#807)。pattern_id と pattern_note を一緒に送る。AI の案(#1338)は recommended と recommended_reason を一緒に送る。
   * 本人だけ(#1336)は human_only。次の日にやる物を選ぶ質問(#1834)は next_day
   */
  hint?: { patternId?: unknown; patternNote?: unknown; recommended?: unknown; recommendedReason?: unknown; humanOnly?: unknown; nextDay?: unknown; purpose?: unknown }
): ApiQuestion {
  assertText(text, "question text", 5_000);
  assertText(taskId, "taskId", 100);
  // 判断待ちはAIが人間に聞くための状態。人間が質問を作ると、どのAIも触れない判断待ちになった
  if (!actor.startsWith("ai:")) {
    throw new ValidationError("質問(判断待ち)はAIセッションから出してください。人間のメモはコメントに書いてください");
  }
  if (
    options !== undefined &&
    (!Array.isArray(options) ||
      options.length > 10 ||
      options.some((o) => typeof o !== "string" || o.length > 200))
  ) {
    throw new ValidationError("options は200文字までの文字列を10個までにしてください");
  }
  // 空の選択肢は押せない空のボタンになる
  if (options?.some((o) => !o.trim())) throw new ValidationError("空の選択肢は使えません。選択肢には文字を入れてください");
  const ambiguous = options?.find((o) => ambiguousArchiveOption(o));
  if (ambiguous !== undefined) {
    throw new ValidationError(
      `選択肢「${ambiguous}」は片付けの選択肢と紛らわしいです。タスクを片付ける選択肢なら「${ARCHIVE_OPTION}」とだけ書き、理由は質問文に書いてください。作業の中身なら「ログをアーカイブ」のように対象を書いてください`
    );
  }
  const ambiguousTakeBack = options?.find((o) => ambiguousTakeBackOption(o));
  if (ambiguousTakeBack !== undefined) {
    throw new ValidationError(
      `選択肢「${ambiguousTakeBack}」は頭の記号のため、選ばれても担当を人間に戻せません。担当を戻す選択肢は「${TAKE_BACK_OPTION}」と書いてください(頭に A. や 1) を付けない)`
    );
  }
  // 判断待ちに変える前に確かめる(断った時に、判断待ちだけが残らないように)
  const pattern = patternOf(hint);
  const pick = aiPickOf(options, hint);
  const humanOnly = humanOnlyOf(hint);
  const nextDay = nextDayOf(options, hint);
  // 何のためのタスクか(#1625)。質問と一緒に書くと、タスクに残る
  const purpose = parsePurpose(hint?.purpose);
  if ("error" in purpose) throw new ValidationError(purpose.error);
  const db = getDb();
  const task = db.select().from(tasks).where(eq(tasks.id, taskId)).get();
  if (!task) throw new ValidationError(`task not found: ${taskId}`);
  // 完了済みタスクへの質問はステータスと完了記録を破壊するため拒否(補足はadd_commentで)
  if (["done", "archived"].includes(task.status)) {
    throw new ValidationError(
      "完了/アーカイブ済みのタスクには質問できません。補足は add_comment を使ってください"
    );
  }
  // 報告待ち(#459)に質問すると、人間が選ぶ前の報告が判断待ちに変わり、報告が人間の番から消えた
  if (isReportPending(task)) {
    throw new ValidationError("報告済みで、人間が選ぶのを待っています。質問は出せません。補足は add_comment を使ってください");
  }

  // 名指しの委任は、名指しのセッションに任せる(他のセッションが質問すると回答が名指し側に届き、質問者は待ち続けた)。
  // 名指しのAIの作業用の子(「名前-札」。#814 の C)は、名指しの本人と同じに扱う。断ると、子はコメントで聞き、
  // 人間の画面では「AIの番」に入ったまま、子も人間も相手を待って24時間止まった(32回目)
  if (
    actor.startsWith("ai:") &&
    task.assigneeType === "ai" &&
    task.assigneeId &&
    !reportedByMine(actor, `ai:${task.assigneeId}`) &&
    // 逆に、子の名指しの物を受付の親が引き取った時も聞ける(#1665。子は報告の後に終わる事が多い)
    !reportedByMine(`ai:${task.assigneeId}`, actor)
  ) {
    throw new ValidationError(
      `このタスクは ai:${task.assigneeId} の名指しです。補足は add_comment で残してください(名指しのセッションが占有中なら、外れるまで書けません)`
    );
  }
  // 他のセッションの質問中に質問を重ねない。重ねると「質問: …」が上書きされ、
  // 先の質問に回答が付いても判断待ちのまま残り、先に聞いたセッションが再開できない
  if (task.status === "waiting" && actor.startsWith("ai:")) {
    const others = db
      .select({ askedBy: questions.askedBy })
      .from(questions)
      .where(and(eq(questions.taskId, taskId), isNull(questions.answeredAt)))
      .all()
      .filter((q) => q.askedBy !== actor);
    if (others.length > 0) {
      throw new ValidationError("他のセッションの質問に回答が付くまで、このタスクには質問できません。補足は add_comment を使ってください");
    }
  }

  // 先にステータス遷移(claimガード含む)を通す。拒否されるセッションの
  // 質問レコードだけが残る事故を防ぐため、質問の挿入はその後
  const summary = text.trim().slice(0, 60);
  // 他者待ち・Backlog・Inbox で質問した時は、回答後に元の置き場(と待ち相手)へ戻す。
  // 先送り中の Backlog が回答で Todo に浮上しないように。Todo・作業中からの質問は Todo で再開する。
  // 既に判断待ちなら、最初の質問が覚えている置き場を引き継ぐ
  const prev =
    ["waiting_ext", "backlog", "inbox"].includes(placeOf(task)) ||
    // 人間担当の作業中は、回答後も作業中へ戻す(人間の「作業中」を Todo へ落とさない)
    (task.status === "doing" && task.assigneeType !== "ai")
      ? {
          // 他者待ちは「Todo + 待ち相手」で持つが、戻り先は置き場(waiting_ext)として覚える(lib/place.ts)
          prevStatus: placeOf(task),
          prevWaitingFor: placeOf(task) === "waiting_ext" ? task.waitingFor : null,
          prevClaimedBy: task.claimedBy === actor ? actor : null,
        }
      : task.status === "waiting"
        ? (() => {
            const first = db
              .select()
              .from(questions)
              .where(and(eq(questions.taskId, taskId), isNull(questions.answeredAt)))
              .orderBy(asc(questions.createdAt))
              .get();
            return {
              prevStatus: first?.prevStatus ?? null,
              prevWaitingFor: first?.prevWaitingFor ?? null,
              // 同じ質問者が重ねて質問した時は、最初の質問の占有を引き継ぐ(判断待ちの間は占有が外れている)
              prevClaimedBy: first?.askedBy === actor ? first.prevClaimedBy : null,
            };
          })()
        : {
            prevStatus: null,
            prevWaitingFor: null,
            // 人間担当の Todo を claim して手伝う物も、回答後に占有を戻す(往復1回で手伝いが切れていた)
            prevClaimedBy: task.assigneeType !== "ai" && task.claimedBy === actor ? actor : null,
          };
  updateTask(taskId, { status: "waiting", waitingFor: `質問: ${summary}` }, actor, { allowWaiting: true });
  if (purpose.purpose) db.update(tasks).set({ purpose: purpose.purpose }).where(eq(tasks.id, taskId)).run();

  const row = db
    .insert(questions)
    .values({
      taskId,
      askedBy: actor,
      text: text.trim(),
      options: JSON.stringify(options ?? []),
      createdAt: new Date().toISOString(),
      prevStatus: prev.prevStatus,
      prevWaitingFor: prev.prevWaitingFor,
      prevClaimedBy: prev.prevClaimedBy,
      patternId: pattern.patternId,
      patternNote: pattern.patternNote,
      aiPick: pick.aiPick,
      aiPickReason: pick.aiPickReason,
      humanOnly,
      nextDay,
    })
    .returning()
    .get();

  // 人間の判断がボトルネックなので、質問はすぐ知らせる(デイリーとは別枠)。
  // 夜の0時〜朝7時(#1748)と、画面を見ている最中は持っておく(#646。決まりは lib/pushPolicy.ts)
  void notifyHuman("question", {
    // 画面と同じ「AI <名前>」で出す(セッションが人の名前を名乗っても、人間からの通知に見えないように)
    title: `❓ ${askerLabel(actor)} からの質問`,
    body: `#${task.seq} ${task.title}\n${summary}`,
    // 通知から質問箱の該当質問へ直接開く(QuestionBell が ?q= を読む)
    url: `/?q=${row.id}`,
    tag: `question-${row.id}`,
  }).catch(() => {});
  // 秘書の案は、毎時の回を待たずに作り始める(#1625)。本人だけの質問には、案を作らない
  if (!humanOnly) draftsSoon();

  return toApiQuestion(row, task);
}

/**
 * 未回答の質問(古い順 = 待たせている順)。
 * タスクが完了/アーカイブ済み(または削除済み)なら、その質問はもう判断を要しないので
 * 一覧・件数・通知から外す。質問レコード自体は消さないので、タスクを戻せば再び浮上する
 */
export function listOpenQuestions(): ApiQuestion[] {
  const db = getDb();
  const rows = db
    .select({ q: questions, seq: tasks.seq, title: tasks.title })
    .from(questions)
    .innerJoin(tasks, eq(questions.taskId, tasks.id))
    .where(openQuestionWhere())
    .orderBy(asc(questions.createdAt))
    .all();
  return rows.map((r) => toApiQuestion(r.q, { seq: r.seq, title: r.title }));
}

const openQuestionWhere = () => and(isNull(questions.answeredAt), notInArray(tasks.status, CLOSED_TASK_STATUSES));

/**
 * 判断待ちの質問の、タスクの id。質問ごとに1つ入る(重ねた質問は、その数だけ入る)。
 * 質問の一覧(listOpenQuestions)と同じく、終わったタスク(done・archived)の質問は入れない。
 * skip を付けると、当てはまる質問を除く(夜の間に預かっている質問。#1748)。
 * あなたの番の数(/api/counts)が、答えの無いまま終わったタスクの質問を数え、AI の画面の数より1つ多かった(#1052)
 */
export function openQuestionTaskIds(skip: (taskId: string, askedBy: string, at: string) => boolean = () => false): string[] {
  return getDb()
    .select({ taskId: questions.taskId, askedBy: questions.askedBy, at: questions.createdAt })
    .from(questions)
    .innerJoin(tasks, eq(questions.taskId, tasks.id))
    .where(openQuestionWhere())
    .all()
    .filter((r) => !skip(r.taskId, r.askedBy, r.at))
    .map((r) => r.taskId);
}

/** 判断待ちの質問の件数だけ(サイドバーの数。行を読み込まずに数える。#457) */
export function countOpenQuestions(): number {
  return (
    getDb()
      .select({ n: sql<number>`count(*)` })
      .from(questions)
      .innerJoin(tasks, eq(questions.taskId, tasks.id))
      .where(openQuestionWhere())
      .get()?.n ?? 0
  );
}

/** 質問が「判断待ち」として意味を持たなくなるタスク状態 */
export const CLOSED_TASK_STATUSES: string[] = ["done", "archived"];

/** タスクに紐づく質問(新しい順)。get_taskとブリーフィングで使う */
/** 質問の付いたタスクの番号。質問が無ければ null(#440: 答えに添えた写真を、そのタスクに付ける) */
export function questionTaskId(questionId: number): string | null {
  return getDb().select({ taskId: questions.taskId }).from(questions).where(eq(questions.id, questionId)).get()?.taskId ?? null;
}

/** 答えの済んだ、長い質問の全文(#1785)。答えのコメントには頭だけが残るので、画面が全文を引けるように渡す */
export function askedInFull(taskId: string): AskedFull[] {
  return questionsForTask(taskId).flatMap((q) =>
    q.answeredAt && q.text.length > QUOTE_MAX ? [{ id: q.id, text: q.text, options: q.options, answer: q.answer ?? "", answeredAt: q.answeredAt }] : []
  );
}

export function questionsForTask(taskId: string): ApiQuestion[] {
  return getDb()
    .select()
    .from(questions)
    .where(eq(questions.taskId, taskId))
    .orderBy(desc(questions.createdAt))
    .all()
    .map((r) => toApiQuestion(r));
}

/**
 * 回答する。回答はコメントとして履歴にも残り、
 * タスクが判断待ちのままならTodoへ自動復帰させる。
 */
export function answerQuestion(
  questionId: number,
  answer: string,
  actor: Actor,
  /** クローンの下書き(#1261)の「この答えで送る」「直して送る」から送った時の、下書きの番号。直したかを数えるため */
  opts: { fromDraft?: number | null; words?: string } = {}
): { question: ApiQuestion; task: Task | null; withdrawnOthers?: number; differedDraft?: number } {
  assertText(answer, "answer", 20_000);
  // 質問は「人間の判断」を求めるもの。AIの自己回答でループを閉じさせない
  if (actor !== "human") {
    throw new ValidationError("質問への回答は人間のみが行えます");
  }
  const db = getDb();
  const row = db.select().from(questions).where(eq(questions.id, questionId)).get();
  if (!row) throw new ValidationError(`question not found: ${questionId}`);
  if (row.answeredAt) throw new ValidationError("この質問は別の場所で回答済みです");
  // 履歴に残す本文を先に組み立てて確かめる(質問は長いと頭だけ添える)。
  // 質問を回答済みにした後で本文が長さで落ちると、質問ゼロの判断待ちが残った
  const quoted = quoteQuestion(row.text);
  const body = `💬 回答: ${answer.trim()}\n(質問: ${quoted})`;
  assertText(body, "answer", RECORD_MAX);

  return db.transaction(() => answerInTransaction(row, answer, body, actor, opts.fromDraft ?? null, opts.words));
}

/** 回答の書き込み(質問・履歴・タスクの状態)。途中で失敗したら全部書かない */
function answerInTransaction(
  row: QuestionRow,
  answer: string,
  body: string,
  actor: Actor,
  fromDraft: number | null,
  /** 添えた物の知らせを付ける前の文。秘書の案とは、こちらで比べる(#1811) */
  words = answer
): { question: ApiQuestion; task: Task | null; withdrawnOthers?: number; differedDraft?: number } {
  const db = getDb();
  const questionId = row.id;
  const answeredAt = new Date().toISOString();
  db.update(questions)
    .set({ answer: answer.trim(), answeredBy: actor, answeredAt })
    .where(eq(questions.id, questionId))
    .run();
  // クローンの下書き(#1261)を閉じる(そのまま・直した・ほかの答え・クローンが答えた)。どの道で答えても、ここを通る。
  // 下書きと違う答えなら、その番号を返す(画面が一言の訳の欄を出す。#1439)
  const differedDraft = resolveQuestionDraft(questionId, words.trim() ? words : answer, actor, fromDraft, answeredAt);

  // 履歴にも回答を残す(コメントとして)
  addComment(row.taskId, body, actor, "answer");

  // 他に未回答の質問が無ければ、判断待ち→Todoへ自動復帰
  let task: Task | null = null;
  const remaining = db
    .select({ id: questions.id })
    .from(questions)
    .where(and(eq(questions.taskId, row.taskId), isNull(questions.answeredAt)))
    .get();
  const current = db.select().from(tasks).where(eq(tasks.id, row.taskId)).get();
  // 質問したAIが作業中にしていたか(回答で戻す移動の前に見る。移動の後は人間の記録になる)
  // 質問した時に占有していたか(2回目の質問・人間が始めた作業中を claim して手伝った物も含む)で決める
  // 人間が引き取った(質問者の claim の後で人間が自分で作業中にした)物は戻さない(「自分でやる」と答えても占有が戻った)
  // 「自分でやる」は、担当を人間に戻す(#364。下で行う)。質問したAIの占有は戻さない
  const takeBack = actor === "human" && !archivesTask(row.options, answer) && takesBackTask(row.options, answer);
  const askerWasDoing =
    row.askedBy.startsWith("ai:") &&
    !humanTookOver(row.taskId, row.askedBy) &&
    (row.prevClaimedBy === row.askedBy || lastDoingBy(row.taskId) === row.askedBy);
  if (current && !remaining && current.status === "waiting") {
    // 質問前の置き場へ戻す(他者待ちは待ち相手ごと。Backlog・Inbox・人間担当の作業中はそのまま。AI担当の Todo・作業中は Todo で再開)
    task =
      row.prevStatus && ["waiting_ext", "backlog", "inbox", "doing"].includes(row.prevStatus)
        ? updateTask(row.taskId, { status: row.prevStatus, waitingFor: row.prevWaitingFor ?? "" }, actor, { reason: "answer" })
        : updateTask(row.taskId, { status: "todo", waitingFor: "" }, actor, { reason: "answer" });
    // 人間担当の作業中を質問したAIが進めていた物は、そのAIの占有も戻す(回答の後に作業が宙に浮かないように)
    if (
      task &&
      !takeBack &&
      current.assigneeType !== "ai" &&
      ((row.prevStatus === "doing" && askerWasDoing) || (task.status === "todo" && row.prevClaimedBy === row.askedBy))
    ) {
      // 占有の時刻は回答の時刻にする。回答より後にすると「回答の後に質問者が claim した=受け取り済み」に見え、
      // 回答が届かないまま24時間止まった
      db.update(tasks).set({ claimedBy: row.askedBy, claimedAt: answeredAt }).where(eq(tasks.id, row.taskId)).run();
      const restored = db.select().from(tasks).where(eq(tasks.id, row.taskId)).get();
      task = restored ? toApi(restored) : task;
    }
  } else if (current) {
    task = toApi(current);
  }
  // 「Archive してよいか」への「Archive する」は、人間の片付けとして台帳が行う
  // (AIは Archive できないので、答えても誰も片付けず、共有プールに出続けていた)
  // 空白と大文字小文字は無視して比べる(「Archiveする」と打っても片付かなかった)。選択肢に無い質問への
  // 自由記述でも、人間がこの語で答えたなら片付ける。残りの質問は Archive で取り下がる(重ねた質問で行き止まりになった)
  let withdrawnOthers = 0;
  if (actor === "human" && archivesTask(row.options, answer)) {
    // 片付けで取り下がる他の質問の数を返す(黙って取り下がっていた)
    withdrawnOthers = withdrawOtherQuestions(row.taskId, actor, answeredAt, ARCHIVE_WITHDRAWN);
    task = updateTask(row.taskId, { status: "archived" }, actor) ?? task;
  }

  // 「自分でやる」は、担当を人間に戻し、AIの占有も外す(#364)。AIは人間が決めた担当を変えられないので、
  // 答えても誰も戻さず、AIの一覧(委任・回答)に残り続けた
  if (takeBack) {
    // 重ねた質問も取り下げる(判断待ちのまま人間担当にすると、誰も答えない質問が残る)
    withdrawnOthers = withdrawOtherQuestions(row.taskId, actor, answeredAt, TAKE_BACK_WITHDRAWN);
    // 完了した後のやり取り(#1816)の途中なら、人間のやり直しになる。控えを残すと「AI の答えを待っている」と出続けた
    const talk = readTalk(db.select().from(tasks).where(eq(tasks.id, row.taskId)).get()?.talk);
    if (talk) db.update(tasks).set({ talk: null, ...talkPutBack(talk, task ?? {}, false) }).where(eq(tasks.id, row.taskId)).run();
    const now = db.select().from(tasks).where(eq(tasks.id, row.taskId)).get();
    if (now) {
      // AIが進めていた作業中は Todo へ(人間はまだ始めていない)。人間が自分で作業中にした物はそのまま
      const toTodo = now.status === "doing" && lastDoingBy(row.taskId) !== "human";
      // 占有は質問の時に外れている。上で質問者の占有を戻さず、担当が人間に変われば台帳が外す
      task = updateTask(row.taskId, { assigneeType: "human", assigneeId: "", ...(toTodo ? { status: "todo" } : {}) }, actor, { reason: "answer" }) ?? task;
    }
  }

  // 待っている(#460)で足した前提は、答えた時点で待ち終わり。残すと、AIは前提待ちとして手を止め、
  // 人間の AI画面は「AIの番」と出した(29回目)。片付けた物は外さない(閉じたタスクの前提は誰も見ない)
  if (actor === "human" && !archivesTask(row.options, answer)) endWaitOnPrereqs(row.taskId, actor, "質問に答えたため");

  // 次の日にやる物を、朝になってから選んだ時は、その場で今日やるに入れる(#1834)。前の晩に選んだ分は、毎時の仕事が朝に入れる
  if (row.nextDay && actor === "human") {
    raiseNextDay(new Date(answeredAt));
    const now = task && db.select().from(tasks).where(eq(tasks.id, row.taskId)).get();
    if (now) task = toApi(now);
  }

  const updated = db.select().from(questions).where(eq(questions.id, questionId)).get()!;
  return { question: toApiQuestion(updated), task, ...(withdrawnOthers ? { withdrawnOthers } : {}), ...(differedDraft ? { differedDraft } : {}) };
}

/**
 * クローン(#1261 の段3)の答え。人間が任せた種類の質問に、選択肢を1つ選んで答える。
 * 人間の答えと同じ道(answerInTransaction)を、actor = clone で通る(答えた人の欄・履歴・タスクの戻し方は同じ)。
 * 人間の答えと見分けるため、答えた人は clone、履歴の文は「💬 回答(秘書)」で始める(#1371。前の履歴は「💬 回答(クローン)」で始まる)。
 * 最後の確かめもここでする(任せた種類か・選択肢があるか・断る言葉が無いか。lib/clone/guard.ts)。
 * within は、同じ書き込みの中で動かす(クローンの記録を、答えと一緒に残す)
 */
export function answerQuestionAsClone<T>(
  questionId: number,
  option: string,
  reason: string,
  within: (result: { question: ApiQuestion; task: Task | null }, row: QuestionRow) => T
): { question: ApiQuestion; task: Task | null; record: T } {
  const db = getDb();
  return db.transaction(() => {
    const row = db.select().from(questions).where(eq(questions.id, questionId)).get();
    if (!row) throw new ValidationError(`question not found: ${questionId}`);
    if (row.answeredAt) throw new ValidationError("この質問は別の場所で回答済みです");
    const task = db.select({ status: tasks.status }).from(tasks).where(eq(tasks.id, row.taskId)).get();
    if (!task || CLOSED_TASK_STATUSES.includes(task.status)) throw new ValidationError("終わったタスクの質問です");
    if (!row.askedBy.startsWith("ai:")) throw new ValidationError("AI の質問ではありません");
    if (!kindEnabled(kindKey(aiFamilyRoot(row.askedBy), "question"))) throw new ValidationError("人間が任せていない種類の質問です");
    const refusal = cloneAnswerRefusal({ text: row.text, options: parseJsonOptions(row.options).map(String), humanOnly: row.humanOnly }, option);
    if (refusal) throw new ValidationError(refusal);
    const why = reason.replace(/\s+/g, " ").trim();
    const quoted = quoteQuestion(row.text);
    const body = `💬 回答(秘書): ${option}\n訳: ${why}\n(質問: ${quoted})\n(人間の秘書が、人間の代わりに選びました。人間の答えではありません)`;
    assertText(body, "answer", RECORD_MAX);
    const result = answerInTransaction(row, option, body, CLONE_ACTOR, null);
    const record = within(result, row);
    return { question: result.question, task: result.task, record };
  });
}

/**
 * 残りの未回答の質問を取り下げ、最も古い質問の前の置き場(他者待ちなら相手ごと)へ戻す。取り下げた数を返す。
 * 片付け(「Archive する」)と、担当を人間に戻す(「自分でやる」。#364)で使う
 */
function withdrawOtherQuestions(taskId: string, actor: Actor, answeredAt: string, note: string): number {
  const db = getDb();
  const others = db
    .select()
    .from(questions)
    .where(and(eq(questions.taskId, taskId), isNull(questions.answeredAt)))
    .orderBy(asc(questions.createdAt), asc(questions.id))
    .all();
  if (others.length > 0) {
    // 判断待ちのまま片付けると待ち相手が消え、取り消しても Todo に落ちた
    db.update(questions)
      .set({ answer: note, answeredBy: actor, answeredAt })
      .where(and(eq(questions.taskId, taskId), isNull(questions.answeredAt)))
      .run();
    const first = others[0];
    updateTask(
      taskId,
      first.prevStatus && ["waiting_ext", "backlog", "inbox", "doing"].includes(first.prevStatus)
        ? { status: first.prevStatus, waitingFor: first.prevWaitingFor ?? "" }
        : { status: "todo", waitingFor: "" },
      actor,
      { reason: "answer" }
    );
  }
  return others.length;
}

/**
 * 判断待ちのタスクに人間がコメントを書いたら、最も古い未回答の質問への回答として扱う。
 * 選択肢を押さずにコメント欄で答えると、質問は未回答のまま残り、AIは待ち続けていた。
 * 回答にしたら質問を返す(判断待ちでない・質問が無い時は null。呼び出し側は普通のコメントとして書く)
 */
export function answerViaComment(taskId: string, text: string, actor: Actor): ApiQuestion | null {
  return answerViaCommentWithTask(taskId, text, actor)?.question ?? null;
}

/** コメント欄での回答。回答後のタスクも返す(「Archive する」で片付いたかを画面が知るため) */
export function answerViaCommentWithTask(
  taskId: string,
  text: string,
  actor: Actor
): { question: ApiQuestion; task: Task | null; withdrawnOthers?: number } | null {
  if (actor !== "human") return null;
  const db = getDb();
  const task = db.select().from(tasks).where(eq(tasks.id, taskId)).get();
  if (!task || task.status !== "waiting") return null;
  const open = db
    .select()
    .from(questions)
    .where(and(eq(questions.taskId, taskId), isNull(questions.answeredAt)))
    .orderBy(asc(questions.createdAt), asc(questions.id))
    .all();
  if (open.length === 0) return null;
  // 「Archive する」は、片付けを聞いた質問への回答にする(重ねた質問では最も古い作業の質問に入り、片付けの質問が残った)
  // 回答先は画面の予告と同じ関数で決める(片付けの回答 → 選択肢が1つの質問と一致 → 最も古い質問)
  const target = pickAnswerTarget(
    open.map((q) => ({ row: q, options: parseJsonOptions(q.options).filter((o): o is string => typeof o === "string") })),
    text
  )!.row;
  return answerQuestion(target.id, text, actor);
}

function parseJsonOptions(options: string | null): string[] {
  try {
    const v = JSON.parse(options ?? "null");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
