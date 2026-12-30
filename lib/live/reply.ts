/**
 * AI の質問と報告に、声で返す(#1859。人間が決めた): 質問の答え・報告の「決める事」で選んだ物・続けて依頼。
 * 画面で押したのと同じ道を通るので、担当の AI には、いつもの答え・差し戻しとして届く。
 * - はっきり選んだ答えは、その場で送る。秘書の窓の「戻す」1回で、答える前の形に戻る
 * - お金・外への送信・公開・本番・削除など、戻せない事につながる答えは、読み上げて「はい」を待つ(lib/live/confirm.ts)
 * - AI がもう受け取っていたら、答えは消さずに「取り消す」と伝える(消すと、AI の手元にだけ古い答えが残る)
 */
import { sql } from "drizzle-orm";
import { archivesWithOptions, pickAnswerTarget, withWrittenText } from "../answerTarget";
import { pendingExtras } from "../clone/outcome";
import { blockedWord } from "../clone/guard";
import { getDb } from "../db";
import { askLine } from "../gist";
import { chosenSeq } from "../nextDayRules";
import { VOICE_PEN } from "../pen";
import { type ApiQuestion, answerQuestion, questionsForTask } from "../questions";
import { sendTo, writeHumanComment } from "../reach";
import { ASK_BACK, type Decision, LATER_LABEL, type Pick, replyWords, withExtras } from "../reportDecisions";
import { latestDecisions, replyFromPicks } from "../reportReply";
import { getTask, isReportPending, listTasks, reviewTaskWithDraft, type Task, ValidationError } from "../tasks";
import { isAppActor } from "./app";
import type { Done } from "./moves";
import { isShut, short } from "./moves";
import { LIVE_ASK, sayText } from "./rules";

export interface ReplyInput {
  /** 質問の答え(1行目が選んだ選択肢、2行目からが条件)・報告に添える言葉・続けて頼む事 */
  text: string;
  /** 報告の決める事ごとに選んだ、選択肢の文 */
  picks?: string[];
}
type Row = Record<string, unknown>;
/** 送った返事を、送る前の形に戻すための控え */
export interface Sent {
  sent: {
    /** 送った中身。取り消す時に、AI へ伝える */
    words: string;
    /** 変わったタスクの欄の、前と後 */
    rows: { id: string; before: Row; after: Row }[];
    /** 閉じた質問・書いた記録・閉じた秘書の下書き・外れた前提 */
    asks: number[];
    log: number[];
    drafts: Row[];
    deps: Row[];
  };
  /** AI がもう受け取っていたので、取り消しを伝えた */
  told?: true;
}
/** 送る前に、決まった事 */
export interface Plan {
  /** 読み上げる文 */
  say: string;
  /** 読んだか確かめる印(質問の番号・報告の時刻)。続けて依頼には無い */
  stamp?: string;
  risky: boolean;
  send: () => Done<Sent | { none: true }>;
}

/** 迷っている言葉で終わる物。答えにしない */
const UNSURE = /(?:かな[ぁあー]?|かも(?:ね|な|しれない)?|どうしよう(?:か|かな)?|迷(?:う|ってる|っている|うな|うね)|悩(?:む|んでる|んでいる|むな|むね)|(?:分|わ)から(?:ない|ん)(?:な|ね)?)[。、….!!??\s]*$/;
export const isUnsure = (said: string): boolean => UNSURE.test(said.trim());

/** クローンに答えさせない話の言葉(lib/clone/guard.ts)に、足す物。取り返しのつかない約束と、外へ出す話 */
const MORE_RISK = /公開|契約|解約|申し?込|退会|発注|連絡/;
/** 「見送る」は、送る話ではない */
const isRisky = (...parts: (string | null | undefined)[]) => parts.map((s) => (s ?? "").replaceAll("見送", "")).some((s) => !!blockedWord(s) || MORE_RISK.test(s));

const flat = (s: string) => s.normalize("NFKC").replace(/[\s。、.,「」『』"'`*]/g, "").toLowerCase();
/** 選択肢の番号。空白と記号の違いは見ない。無ければ -1 */
function optionAt(options: readonly string[], text: string): number {
  const exact = options.findIndex((o) => o.trim() === text.trim());
  if (exact >= 0) return exact;
  const hits = options.flatMap((o, i) => (flat(o) === flat(text) ? [i] : []));
  return hits.length === 1 ? hits[0] : -1;
}
const listed = (options: readonly string[]) => options.map((o) => `「${o}」`).join("");

const openAsks = (id: string) =>
  questionsForTask(id)
    .filter((q) => !q.answeredAt)
    .reverse();
const decidable = (t: Task): Decision[] => (isReportPending(t) ? withExtras(latestDecisions(t.id), pendingExtras(t.id, t.reportedAt!)) : []);
const askStamp = (q: ApiQuestion) => `q${q.id}`;
const reportStamp = (t: Task) => `r${t.id}@${t.reportedAt}`;

// ---- 答える前に読む ----

const READ_KEY = "live.read";
const READ_KEEP = 50;
const readList = (): string[] => {
  const raw = getDb().get<{ value: string }>(sql`SELECT value FROM meta WHERE key = ${READ_KEY}`)?.value;
  return raw ? (JSON.parse(raw) as string[]) : [];
};
/** 話し相手の AI に渡した質問と報告を覚える。中身を読まずに、別の質問へ答えるのを止めるため */
function noteRead(stamps: string[]) {
  if (!stamps.length) return;
  const value = JSON.stringify([...new Set([...stamps, ...readList()])].slice(0, READ_KEEP));
  getDb().run(sql`INSERT INTO meta (key, value) VALUES (${READ_KEY}, ${value}) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
}

/** 答えを待つ質問と、報告の決める事。声で答えるのに要る物(背景・勧め)を添えた、短い形。質問は、画面と同じに古い方から(stamp があれば、その質問) */
export function toAnswer(t: Task, withAbout = true, stamp?: string) {
  const asks = openAsks(t.id);
  const q = asks.find((x) => askStamp(x) === stamp) ?? asks[0];
  const decide = decidable(t);
  noteRead([...(q ? [askStamp(q)] : []), ...(decide.length ? [reportStamp(t)] : [])]);
  return {
    question: q
      ? {
          ask: sayText(askLine(q.text)),
          options: q.options,
          ...(withAbout ? { about: sayText(q.text, LIVE_ASK) } : {}),
          ...(q.aiPick ? { pick: q.aiPick, why: q.aiPickReason ?? "" } : {}),
          ...(asks.length > 1 ? { more: asks.length - 1 } : {}),
        }
      : null,
    decide: decide.map((d) => ({
      ask: sayText(d.ask),
      options: d.options,
      ...(d.background ? { background: sayText(d.background) } : {}),
      ...(d.undecided ? { undecided: sayText(d.undecided) } : {}),
      ...(d.pick !== null ? { pick: d.options[d.pick], why: d.why ?? "" } : {}),
    })),
  };
}

// ---- 何を送るかを決める ----

function planQuestion(task: Task, q: ApiQuestion, text: string): Plan {
  if (!text) throw new ValidationError("answer は、text に、質問の答えを書いてください");
  const { options } = q;
  const [head, ...rest] = text.split("\n");
  const at = optionAt(options, head);
  if (at < 0 && options.length && /^[0-9a-zア-エ][.番)]?$/i.test(head.normalize("NFKC").trim())) throw new ValidationError(`答えは、番号でなく、選択肢の文で書いてください: ${listed(options)}`);
  const more = rest.join("\n").trim();
  const answer = at < 0 ? text : withWrittenText(options[at], more);
  const ask = sayText(askLine(q.text), 80);
  const name = `「${short(task)}」の質問「${ask}」`;
  const words = at < 0 ? `「${text}」` : `「${options[at]}」${more ? `(添えた言葉: ${more})` : ""}`;
  const day = q.nextDay ? chosenSeq(answer, options) : null;
  const other = day ? listTasks({ q: `#${day}` })[0]?.id : undefined;
  return {
    say: `${name}に、${words}と答えます`,
    stamp: askStamp(q),
    risky: q.humanOnly || isRisky(q.text, answer),
    send: () => ({
      ...write(task, `${name}に、声で答えました: ${words}`, words, () => answerQuestion(q.id, answer, "human"), {
        also: other,
        // 片付けは、次の回や前提も一緒に動くので、控えからは戻せない
        fixed: archivesWithOptions(options, answer),
      }),
      ...(at < 0 && options.length ? { note: "選択肢に無い答えなので、言葉のまま送りました" } : {}),
    }),
  };
}

function planPicks(task: Task, decisions: Decision[], { text, picks }: ReplyInput): Plan {
  // 決める事が1つなら、質問と同じに text の1行目で選べる
  const alone = !picks?.length && decisions.length === 1;
  const [head, ...rest] = text.split("\n");
  const chosen = alone ? [head] : (picks ?? []);
  const note = alone ? rest.join("\n").trim() : text;
  if (chosen.length !== decisions.length) {
    throw new ValidationError(`この報告には、決める事が${decisions.length}つあります。picks に、${decisions.map((d) => `「${d.ask}」`).join("")}の順に、選んだ選択肢の文を並べてください。まだ決めない物は「${LATER_LABEL}」と書きます`);
  }
  const list = chosen.map((c, i): Pick => {
    const opt = optionAt(decisions[i].options, c);
    if (opt >= 0) return { opt };
    if (flat(c) === flat(LATER_LABEL)) return { later: true };
    const back = optionAt(ASK_BACK, c);
    if (back >= 0) return { back };
    throw new ValidationError(`「${decisions[i].ask}」の選択肢は、${listed(decisions[i].options)}です。その文のまま書いてください。選択肢に無い答えの時は、redo で、人間の言葉のまま送ります`);
  });
  if (list.every((p) => "later" in p)) throw new ValidationError("まだ1つも決まっていません。何も送っていません");
  const reply = replyFromPicks(task.id, { picks: list, note, reportedAt: task.reportedAt });
  const words = `${decisions.length > 1 ? replyWords(decisions, list) : `「${replyWords(decisions, list)}」`}${note ? `(添えた言葉: ${note})` : ""}`;
  const asks = decisions.map((d) => `「${sayText(d.ask, 80)}」`).join("");
  return {
    say: `「${short(task)}」の報告の${asks}に、${words} と答えます`,
    stamp: reportStamp(task),
    risky: isRisky(note, ...decisions.flatMap((d, i) => [d.ask, d.background, d.undecided, "opt" in list[i] ? d.options[list[i].opt] : null])),
    send: () => write(task, `「${short(task)}」の報告の${asks}に、声で答えました: ${words}`, words, () => reviewTaskWithDraft(task.id, "reject", reply.text, "human", { picks: reply.picks })),
  };
}

function planRedo(task: Task, text: string): Plan {
  if (!text) throw new ValidationError("redo は、text に、続けて頼む事を書いてください");
  if (!isReportPending(task)) throw new ValidationError("返事を待つ報告がありません。AI に頼む時は、ask を使ってください");
  return {
    say: `「${short(task)}」の報告に、続けて頼みます: ${text}`,
    risky: isRisky(text),
    send: () => write(task, `「${short(task)}」の報告に、続けて頼みました: ${text}`, `「${text}」`, () => reviewTaskWithDraft(task.id, "reject", text, "human")),
  };
}

/** 送る物を決める。できない事は、ここで断る。まだ何も変えない */
export function planReply(task: Task, what: "answer" | "redo", input: ReplyInput): Plan {
  if (what === "redo") return planRedo(task, input.text);
  // いくつか質問がある時は、選択肢の合う物、無ければ古い方
  const asks = openAsks(task.id);
  const fit = asks.filter((x) => optionAt(x.options, input.text.split("\n")[0]) >= 0);
  const q = fit.length === 1 ? fit[0] : pickAnswerTarget(asks, input.text);
  if (q) return planQuestion(task, q, input.text);
  const decisions = decidable(task);
  if (decisions.length) return planPicks(task, decisions, input);
  throw new ValidationError(isReportPending(task) ? "この報告には、選ぶ物がありません。続けて頼む時は redo、済んだ事にする時は done を使ってください" : "このタスクに、答えを待つ質問はありません");
}

/** まだ読んでいない質問・報告なら、読む物を返す。読んだ事にもなるので、次は送れる */
export function unread(task: Task, plan: Plan): string | null {
  if (!plan.stamp || readList().includes(plan.stamp)) return null;
  return `まだ答えていません。先に、答える物を読んでください。人間の答えがこれに合うなら、もう一度、同じ内容で live_do を呼びます: ${JSON.stringify(toAnswer(getTask(task.id)!, true, plan.stamp))}`;
}

// ---- 送る・戻す ----

const rowOf = (id: string) => getDb().get<Row>(sql`SELECT * FROM tasks WHERE id = ${id}`);
/** 戻せるかを比べない欄。ほかの書き込みでも動くため */
const STAMPS = ["updated_at", "updated_by", "moved_at", "moved_by", "moved_what"];

/** 画面で押したのと同じに書き、変わった所を控える。書いた文には、声で言った物の印を付ける */
function write(task: Task, text: string, words: string, fn: () => unknown, { also, fixed = false }: { also?: string; fixed?: boolean } = {}): Done<Sent | { none: true }> {
  const db = getDb();
  const ids = [...new Set([task.id, ...(also ? [also] : [])])];
  const open = () => db.all<{ id: number }>(sql`SELECT id FROM questions WHERE task_id = ${task.id} AND answered_at IS NULL`).map((q) => q.id);
  const drafts = () => db.all<Row>(sql`SELECT * FROM clone_drafts WHERE task_id = ${task.id}`);
  const deps = () => db.all<Row>(sql`SELECT * FROM task_deps WHERE task_id = ${task.id}`);
  const since = db.get<{ id: number | null }>(sql`SELECT max(id) AS id FROM activity_log`)?.id ?? 0;
  const was = { rows: ids.map((id) => rowOf(id)!), asks: open(), drafts: drafts(), deps: deps() };
  fn();
  db.run(sql`UPDATE activity_log SET detail = json_set(detail, '$.pen', ${VOICE_PEN}) WHERE id > ${since} AND action = 'comment' AND actor = 'human'`);
  const log = db.all<{ id: number; taskId: string }>(sql`SELECT id, task_id AS taskId FROM activity_log WHERE id > ${since} ORDER BY id`);
  // ほかのタスクにも書いた時(前の形の日課の、次の回への引き継ぎ)は、控えが足りない
  if (fixed || log.some((l) => !ids.includes(l.taskId))) return { text, undo: { none: true } };
  const left = { asks: open(), drafts: drafts(), deps: deps() };
  const same = (a: Row, b: Row) => JSON.stringify(a) === JSON.stringify(b);
  return {
    text,
    undo: {
      sent: {
        words,
        rows: was.rows.map((before, i) => {
          const after = rowOf(ids[i])!;
          const keys = Object.keys(after).filter((k) => before[k] !== after[k]);
          return { id: ids[i], before: Object.fromEntries(keys.map((k) => [k, before[k]])), after: Object.fromEntries(keys.map((k) => [k, after[k]])) };
        }),
        asks: was.asks.filter((id) => !left.asks.includes(id)),
        log: log.map((l) => l.id),
        drafts: was.drafts.filter((d) => !left.drafts.some((x) => same(x, d))),
        deps: was.deps.filter((d) => !left.deps.some((x) => same(x, d))),
      },
    },
  };
}

/** 答えの後に、AI が読んだ・書いた・始めたか。話し相手の AI の書き込みは数えない */
function picked(taskId: string, last: number): boolean {
  const db = getDb();
  const at = db.get<{ at: string }>(sql`SELECT created_at AS at FROM activity_log WHERE id = ${last}`)?.at ?? "";
  return db
    .all<{ actor: string }>(
      sql`SELECT actor FROM activity_log WHERE task_id = ${taskId} AND id > ${last} AND actor LIKE 'ai:%'
        UNION SELECT actor FROM ai_reads WHERE task_id = ${taskId} AND at > ${at}`
    )
    .some((r) => !isAppActor(r.actor));
}

const set = (row: Row) => sql.join(Object.entries(row).map(([k, v]) => sql`${sql.identifier(k)} = ${v}`), sql`, `);
const WORDS_MAX = 200;

/** 送った返事を取り消す。AI がもう受け取っていたら、答えは残して、取り消しを伝える(その時は true) */
export function unsend(task: Task, { sent }: Sent, now: Date): boolean {
  const db = getDb();
  if (isShut(task)) throw new ValidationError("このタスクは、もう済んでいます。やり直す時は、タスクを開いて直してください");
  if (picked(task.id, Math.max(...sent.log))) {
    const words = sent.words.length > WORDS_MAX ? `${sent.words.slice(0, WORDS_MAX)}…` : sent.words;
    const text = `↩️ さっき声で返した ${words} を、取り消します。この返事で進めた所があれば、そこで止めて、どこまで進んだかを書いてください。決める事が残っていれば、もう一度聞いてください。`;
    if (!writeHumanComment(task, text, sendTo(task), VOICE_PEN)?.sentTo) throw new ValidationError("AI がもう受け取っています。取り消す時は、タスクにコメントで書いてください");
    return true;
  }
  for (const { id, before, after } of sent.rows) {
    const cur = rowOf(id);
    if (cur && !Object.keys(after).some((k) => !STAMPS.includes(k) && cur[k] !== after[k])) {
      if (Object.keys(before).length) db.run(sql`UPDATE tasks SET ${set({ ...before, updated_at: now.toISOString(), updated_by: "human" })} WHERE id = ${id}`);
    } else if (id === task.id) throw new ValidationError("この後に、タスクが変わっています。タスクを開いて直してください");
  }
  for (const id of sent.asks) db.run(sql`UPDATE questions SET answer = NULL, answered_by = NULL, answered_at = NULL WHERE id = ${id}`);
  for (const id of sent.log) db.run(sql`DELETE FROM activity_log WHERE id = ${id}`);
  for (const d of sent.drafts) db.run(sql`UPDATE clone_drafts SET ${set(d)} WHERE id = ${d.id}`);
  for (const d of sent.deps) db.run(sql`INSERT OR IGNORE INTO task_deps (task_id, depends_on, created_at, created_by) VALUES (${d.task_id}, ${d.depends_on}, ${d.created_at}, ${d.created_by})`);
  return false;
}
