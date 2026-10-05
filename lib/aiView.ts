/**
 * AIセッションから台帳がどう見えるか(start_session の中身)を1か所で決める。
 *
 * 1つのタスクは1つの欄にだけ出す。欄の優先順は
 * inProgress > rejected > answered > needsResponse > delegatedTodo > stale。
 * 以前は欄ごとに独立に計算していたため、同じタスクが「差し戻し」と「回答あり」の両方に出て、
 * AIが同じタスクを二度完了しようとした。
 *
 * 不変条件(tests/ledger.test.ts): 着手できる未完了のAI担当は、どこかの欄に必ず出る
 */
import type { Actor } from "./auth";
import {
  AI_UNSTARTED_DUE_WINDOW_DAYS,
  claimActive,
  latestCommentByTask,
  listAnswered,
  listNeedsResponse,
  listRejectedOpen,
  listTasks,
  STALE_BUNDLE,
  STALE_KIND_LABELS,
  staleTasks,
  todayStr,
  type Task,
} from "./tasks";

/**
 * 担当スコープ: 呼び出し元セッションのタスクか。
 * assigneeId 未設定は共有プール(誰でも)。人間担当は対象外にしない(停滞の表示などで使う)
 */
export function forMe(task: { assigneeType: string; assigneeId: string | null }, me: Actor): boolean {
  if (task.assigneeType !== "ai") return true;
  if (!task.assigneeId) return true;
  return `ai:${task.assigneeId}` === me;
}

/**
 * 浮上日が未来のタスクは「その日から着手」の意思表示なので、まだ着手対象ではない。
 * ただし締切が今日以前なら先送りより締切を優先して見せる(先送りしたまま締切を過ぎると、誰の欄にも出なかった)
 */
export function notDeferred(task: { scheduledDate: string | null; dueDate?: string | null }): boolean {
  const today = todayStr();
  if (task.dueDate && task.dueDate <= today) return true;
  return !(task.scheduledDate && task.scheduledDate > today);
}

/** 他のセッションが作業占有中か */
export function heldByOther(task: { claimedBy: string | null; claimedAt: string | null }, me: Actor): boolean {
  return !!task.claimedBy && task.claimedBy !== me && claimActive(task);
}

/**
 * 共有プールで順番待ちのAI委任か(停滞ではない)。
 * start_session の queueLength とホームの「AI待ち」の件数を、同じ条件で数える
 */
export function isQueued(task: {
  assigneeType: string;
  assigneeId: string | null;
  status: string;
  scheduledDate: string | null;
  dueDate?: string | null;
  claimedBy: string | null;
  claimedAt: string | null;
}): boolean {
  return (
    task.assigneeType === "ai" &&
    task.status === "todo" &&
    !task.assigneeId &&
    notDeferred(task) &&
    !claimActive(task)
  );
}

function addDaysStr(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00`);
  d.setDate(d.getDate() + days);
  return d.toLocaleDateString("sv-SE");
}

export interface ViewItem {
  id: string;
  seq: number | null;
  title: string;
  status: string;
  task: Task;
  /** 欄ごとの補足(差し戻し理由・回答本文・人間のコメント・停滞の種類) */
  detail?: Record<string, unknown>;
}

export interface SessionView {
  buckets: {
    inProgress: ViewItem[];
    rejected: ViewItem[];
    answered: ViewItem[];
    needsResponse: ViewItem[];
    delegatedTodo: ViewItem[];
    stale: ViewItem[];
  };
  /** 共有プールで順番待ちのAI委任(停滞ではない) */
  queueLength: number;
  /** 人間側の停滞の件数(AIには中身を渡さない) */
  humanStaleCount: number;
}

export function sessionView(me: Actor): SessionView {
  const seen = new Set<string>();
  const item = (task: Task, detail?: Record<string, unknown>): ViewItem => ({
    id: task.id,
    seq: task.seq,
    title: task.title,
    status: task.status,
    task,
    detail,
  });
  /** 先に入った欄を優先し、同じタスクを後ろの欄に出さない */
  const take = (task: Task) => {
    if (seen.has(task.id)) return false;
    seen.add(task.id);
    return true;
  };
  /** やり直し・回答・返信の欄に共通の条件: 自分の担当範囲・先送り中でない・他人が作業中でない */
  const actionable = (t: Task) => forMe(t, me) && notDeferred(t) && !heldByOther(t, me);

  // 欄は1つでも、作業中や差し戻し中に人間が書いた指示・回答は落とさない(本文を添える)
  const latest = latestCommentByTask();
  const humanNote = (t: Task, after?: string | null, withRejection = false): Record<string, unknown> => {
    const c = latest.get(t.id);
    if (!c || c.actor !== "human" || (after && c.at < after)) return {};
    if (c.kind === "answer") return { answer: c.text, answeredAt: c.at };
    // 作業中の日課へ引き継いだ差し戻しは rejected 欄に出ない(1欄の規則)ので、作業中の項目に添える
    if (c.kind === "reject") return withRejection ? { rejection: c.text, rejectedAt: c.at } : {};
    if (c.kind === "withdraw") return {};
    return { humanComment: c.text, humanCommentAt: c.at };
  };

  // 人間担当でも、自分が占有して作業中にした物は自分の作業中に出す
  const inProgress = listTasks({ statuses: ["doing"] })
    .filter((t) => t.claimedBy === me && claimActive(t))
    .filter(take)
    .map((t) => item(t, { claimedAt: t.claimedAt, ...humanNote(t, null, true) }));

  // 人間担当の差し戻しは、完了したセッションにだけ届ける
  const rejected = listRejectedOpen()
    .filter((r) => actionable(r.task) && (r.task.assigneeType === "ai" || r.completedBy === me) && take(r.task))
    .map((r) => item(r.task, { reason: r.reason, rejectedAt: r.rejectedAt, ...humanNote(r.task, r.rejectedAt) }));

  // 人間担当のタスクへの回答は、質問したセッションにだけ届ける
  // 名指しが別のセッションでも、質問した自分には回答を届ける
  const answered = listAnswered()
    .filter(
      (a) =>
        (actionable(a.task) || (a.askedBy === me && notDeferred(a.task) && !heldByOther(a.task, me))) &&
        (a.task.assigneeType === "ai" || a.askedBy === me) &&
        take(a.task)
    )
    .map((a) => item(a.task, { answer: a.answer, answeredAt: a.answeredAt, followUp: a.followUp }));

  // 検収待ちの完了への確認は、完了したセッションにだけ届ける(作業していないセッションが返事をしないように)
  const needsResponse = listNeedsResponse()
    .filter((n) =>
      ["done", "archived"].includes(n.task.status)
        ? n.task.completedBy === me && take(n.task)
        : actionable(n.task) && take(n.task)
    )
    // 着手できるか(Todo・作業中)と、検収待ちの完了への確認か(返信だけで状態は動かさない)を添える
    .map((n) =>
      item(n.task, {
        comment: n.comment,
        commentAt: n.commentAt,
        canStart: ["todo", "doing"].includes(n.task.status),
        ...(["done", "archived"].includes(n.task.status) ? { awaitingReview: true } : {}),
      })
    );

  // 着手できる委任: Todo と、占有の無い作業中(人間が作業中にした・占有が外れた)。
  // 優先度 → 古い順に並べ、上から取れば古い委任が後回しにならない
  const candidates = listTasks({ assigneeType: "ai", statuses: ["todo", "doing"] }).filter(
    (t) => (t.status === "todo" || !claimActive(t)) && actionable(t)
  );
  // 締切超過・3日以内の物を先頭に置く(優先度と起票順だけだと、締切の迫った委任が下に沈む)
  const soon = addDaysStr(todayStr(), AI_UNSTARTED_DUE_WINDOW_DAYS);
  const urgent = (t: Task) => !!t.dueDate && t.dueDate <= soon;
  const delegatedTodo = candidates
    .sort(
      (a, b) =>
        Number(urgent(b)) - Number(urgent(a)) ||
        (urgent(a) && urgent(b) ? a.dueDate!.localeCompare(b.dueDate!) : 0) ||
        (a.priority ?? 9) - (b.priority ?? 9) ||
        a.createdAt.localeCompare(b.createdAt)
    )
    .filter(take)
    .map((t) => item(t, urgent(t) ? { urgent: true, dueDate: t.dueDate } : undefined));

  const allStale = staleTasks();
  const stale = allStale
    .filter((s) => STALE_BUNDLE[s.kind] === "ai" && forMe(s.task, me) && take(s.task))
    .map((s) => item(s.task, { kind: s.kind, label: STALE_KIND_LABELS[s.kind] }));

  const queueLength = candidates.filter(isQueued).length;
  const humanStaleCount = allStale.filter((s) => STALE_BUNDLE[s.kind] !== "ai").length;

  return {
    buckets: { inProgress, rejected, answered, needsResponse, delegatedTodo, stale },
    queueLength,
    humanStaleCount,
  };
}
