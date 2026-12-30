/**
 * 声の会話(#1825)で読む、短い一覧と、タスク1件の短い話。
 * ふつうの一覧(list_tasks・get_task)は長く、声で使うと、待たせた上に説明や金額まで読み上げた
 */
import { TODAY_PARTS, todayParts } from "../briefList";
import { isAutoMark } from "../dailyMarkRules";
import { STATUS_LABEL_JA } from "../labels";
import { nowLabel } from "../chat/time";
import { plainFirstLine } from "../gist";
import { purposesOf } from "../purpose";
import { listOpenQuestions, questionsForTask } from "../questions";
import { nightHeldTasks } from "../night";
import { getTask, getTaskActivity, listTasks, type Task, ValidationError } from "../tasks";
import { isTodayOn, todayKey } from "../todayMarkRules";
import { voiceKind, voiceMarked } from "../voiceMark";
import { yourTurnCounts } from "../waitOn";
import { toAnswer } from "./reply";
import { LIVE_FULL, LIVE_ROWS, LIVE_RULES, LIVE_TODAY, sayText, sayTitle, talkKey } from "./rules";

const day = (d: string) => `${Number(d.slice(5, 7))}月${Number(d.slice(8, 10))}日`;
const clock = (local: string | null) => (local ? local.slice(11, 16) : null);

export interface LiveRow {
  seq: number | null;
  say: string;
  due?: string;
  /** 予定日を過ぎた物だけに付く */
  planned?: string;
  time?: string;
  /** 今日やるの順番の番号 */
  no?: number;
  /** 毎日の物(アプリが自動で今日やるに入れた) */
  daily?: true;
}
const past = (d: string, today: string) => (d < today ? `${day(d)}(過ぎた)` : d === today ? "今日" : day(d));
function row(t: Task, today: string): LiveRow {
  const on = isTodayOn(t, today);
  return {
    seq: t.seq,
    say: sayTitle(t.title),
    ...(t.dueDate ? { due: past(t.dueDate, today) } : {}),
    ...(t.scheduledDate && t.scheduledDate < today && !t.span ? { planned: past(t.scheduledDate, today) } : {}),
    ...(t.timeBlockStart?.startsWith(today) ? { time: clock(t.timeBlockStart)! } : {}),
    ...(on && t.todayNo ? { no: t.todayNo } : {}),
    ...(on && isAutoMark(t) ? { daily: true as const } : {}),
  };
}

/** 今日の物を、急ぐ順に。件数が先頭(#1860)。AI の担当の物は、今日やるの印の付いた物だけ */
function liveToday(now: Date, today: string) {
  const { counts, parts } = todayParts(now, (t) => t.assigneeType !== "ai" || isTodayOn(t, today));
  let left = LIVE_TODAY;
  const shown = TODAY_PARTS.flatMap((p) => {
    const rows = parts[p].slice(0, left).map((t) => row(t, today));
    left -= rows.length;
    return rows.length ? [[p, rows] as const] : [];
  });
  return { counts, ...(counts.all > LIVE_TODAY ? { more: counts.all - LIVE_TODAY } : {}), ...(Object.fromEntries(shown) as Partial<Record<(typeof TODAY_PARTS)[number], LiveRow[]>>) };
}

/** 会話の始まり。読むだけ */
export function liveStart(now = new Date()) {
  const today = todayKey(now);
  // 数は、画面の「あなたの番」と同じ(夜の間に預かっている物・待っている物は数えない)
  const turn = yourTurnCounts(now.getTime(), { night: true });
  const held = nightHeldTasks(now.getTime());
  const questions = listOpenQuestions().filter((q) => !held.has(q.taskId));
  const voice = voiceMarked();
  return {
    talk: talkKey(now),
    now: nowLabel(now),
    rules: LIVE_RULES,
    today: liveToday(now, today),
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
  const full = t.reportedAt ? lastReport(t.id) : null;
  const report = full && sayText(plainFirstLine(full));
  const voice = voiceKind(t);
  const asked = voice === "question" ? questionsForTask(t.id).filter((x) => !x.answeredAt).at(-1) : null;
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
    report,
    // 全文を渡す時は、質問の背景を2度渡さない
    ...toAnswer(t, !voice),
    // 印の付いた物は、画面で答えづらかった物。話せるように、全文も渡す
    ...(voice ? { voice: true, full: sayText(asked?.text ?? full ?? "", LIVE_FULL) } : {}),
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
