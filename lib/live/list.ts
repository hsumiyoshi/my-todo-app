/**
 * 声の会話(#1825)で読む、短い一覧と、タスク1件の短い話。
 * ふつうの一覧(list_tasks・get_task)は長く、声で使うと、待たせた上に説明や金額まで読み上げた
 */
import { isAutoMark } from "../dailyMarkRules";
import { STATUS_LABEL_JA } from "../labels";
import { nowLabel } from "../chat/time";
import { askLine, plainFirstLine } from "../gist";
import { purposesOf } from "../purpose";
import { listOpenQuestions, questionsForTask } from "../questions";
import { nightHeldTasks } from "../night";
import { getTask, getTaskActivity, listTasks, type Task, ValidationError } from "../tasks";
import { todayTasks } from "../todayMark";
import { isTodayOn, todayKey } from "../todayMarkRules";
import { decisionsOf } from "./moves";
import { voiceKind, voiceMarked } from "../voiceMark";
import { yourTurnCounts } from "../waitOn";
import { LIVE_FULL, LIVE_ROWS, LIVE_RULES, sayText, sayTitle, talkKey } from "./rules";

const day = (d: string) => `${Number(d.slice(5, 7))}月${Number(d.slice(8, 10))}日`;
const clock = (local: string | null) => (local ? local.slice(11, 16) : null);

export interface LiveRow {
  seq: number | null;
  say: string;
  due?: string;
  time?: string;
  /** 今日やるの順番の番号 */
  no?: number;
}
function row(t: Task, today: string): LiveRow {
  const due = t.dueDate ? (t.dueDate < today ? `${day(t.dueDate)}(過ぎた)` : t.dueDate === today ? "今日" : day(t.dueDate)) : undefined;
  const time = t.timeBlockStart?.startsWith(today) ? clock(t.timeBlockStart)! : undefined;
  return { seq: t.seq, say: sayTitle(t.title), ...(due ? { due } : {}), ...(time ? { time } : {}), ...(t.todayNo && isTodayOn(t, today) ? { no: t.todayNo } : {}) };
}
const pack = (list: Task[], today: string) => ({ count: list.length, rows: list.slice(0, LIVE_ROWS).map((t) => row(t, today)) });

/** 会話の始まり。読むだけ */
export function liveStart(now = new Date()) {
  const today = todayKey(now);
  const all = todayTasks(now);
  const open = all.filter((t) => t.status !== "done");
  const shown = new Set(all.map((t) => t.id));
  const due = listTasks({ statuses: ["inbox", "todo", "doing", "waiting"] })
    .filter((t) => t.assigneeType !== "ai" && !t.span && !!t.dueDate && t.dueDate <= today && !shown.has(t.id))
    .sort((a, b) => a.dueDate!.localeCompare(b.dueDate!) || (a.seq ?? 0) - (b.seq ?? 0));
  // 数は、画面の「あなたの番」と同じ(夜の間に預かっている物・待っている物は数えない)
  const turn = yourTurnCounts(now.getTime(), { night: true });
  const held = nightHeldTasks(now.getTime());
  const questions = listOpenQuestions().filter((q) => !held.has(q.taskId));
  const voice = voiceMarked();
  return {
    talk: talkKey(now),
    now: nowLabel(now),
    rules: LIVE_RULES,
    today: { ...pack(open.filter((t) => !isAutoMark(t)), today), done: all.length - open.length, daily: open.filter((t) => isAutoMark(t)).length },
    due: pack(due, today),
    answers: {
      questions: turn.questions,
      reports: turn.review,
      first: questions.slice(0, 3).map((q) => ({ seq: q.taskSeq ?? null, say: sayTitle(q.taskTitle ?? "") })),
    },
    // 「声で話す」の印の付いた物(#1852)。付けた順
    voice: { count: voice.length, rows: voice.slice(0, LIVE_ROWS).map(({ task: t, kind }) => ({ seq: t.seq, say: sayTitle(t.title), kind: kind === "question" ? "質問" : "報告" })) },
  };
}

/** タスク1件の短い話。読むだけ */
export function liveTask(seq: number) {
  const hit = listTasks({ q: `#${seq}` })[0];
  const t = hit ? getTask(hit.id) : null;
  if (!t) throw new ValidationError(`#${seq} のタスクは見つかりませんでした`);
  const q = questionsForTask(t.id).find((x) => !x.answeredAt);
  const full = t.reportedAt ? lastReport(t.id) : null;
  const report = full && sayText(plainFirstLine(full));
  const voice = voiceKind(t);
  return {
    seq: t.seq,
    say: sayTitle(t.title),
    status: STATUS_LABEL_JA[t.status] ?? t.status,
    who: t.assigneeType === "ai" ? "AI の担当" : "人間の担当",
    due: t.dueDate ? day(t.dueDate) : null,
    planned: t.scheduledDate ? day(t.scheduledDate) : null,
    time: clock(t.timeBlockStart),
    estimateMin: t.estimateMin,
    purpose: purposesOf([t.id]).get(t.id) ?? null,
    about: sayText(t.description ?? ""),
    steps: t.steps.slice(0, 7).map((s) => sayText(s, 60)),
    question: q ? { ask: sayText(askLine(q.text)), options: q.options ?? [] } : null,
    report,
    decide: report ? decisionsOf(t.id).map((d) => ({ ask: sayText(d.ask), options: d.options })) : [],
    // 印の付いた物は、画面で答えづらかった物。話せるように、全文も渡す
    ...(voice ? { voice: true, full: sayText(voice === "question" ? (q?.text ?? "") : (full ?? ""), LIVE_FULL) } : {}),
    note: "お金の額・健康・家族の細かい事が入っている事がある。聞かれた時だけ、確かめてから声に出す",
  };
}

const REPORT_HEAD = "✅ 完了報告";

/** いちばん新しい完了報告の文 */
function lastReport(id: string): string | null {
  for (const a of getTaskActivity(id)) {
    if (a.action !== "comment") continue;
    const text = (JSON.parse(a.detail ?? "{}") as { text?: string }).text ?? "";
    if (text.startsWith(REPORT_HEAD)) return text.slice(REPORT_HEAD.length);
  }
  return null;
}
