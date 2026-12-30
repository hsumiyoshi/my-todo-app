/**
 * あなたの番の項目を、手続きを待つ物として「待っている」にたたむ(#460)。
 * 待つ手続きを人間のタスクにし(か、既にあるタスクを番号で指し)、元の項目の前提にする。
 * 手続きが終わる(完了か Archive)か、待ち始めた後に AI が書くと、あなたの番に戻る。
 * 日付を待つ時も、「11/15 の結果を見る」のような手続きを日付つきで作れば同じ流れになる
 */
import { and, eq, gt, inArray, like } from "drizzle-orm";
import type { Actor } from "./auth";
import { getDb } from "./db";
import { prerequisitesOf, resolveTaskRef, setPrerequisites } from "./deps";
import { activityLog, questions, taskDeps, tasks } from "./schema";
import { addComment, awaitingAiReply, createTask, getTask, listUnreviewed, ValidationError, type Task } from "./tasks";
import { asideItems } from "./aside";
import { heldAtNight, nightView } from "./night";
import { openQuestionTaskIds } from "./questions";
import { settled } from "./talk";

const CLOSED = ["done", "archived"];

/**
 * 待っている項目。終わっていない前提があり、待ち始めた後に AI が書いていない物だけを返す。
 * since は、終わっていない前提を付けた時刻のうち一番新しい物
 */
export function waitingItems(ids: string[]): Map<string, { since: string; on: number[] }> {
  const out = new Map<string, { since: string; on: number[] }>();
  if (ids.length === 0) return out;
  const db = getDb();
  const edges = db.select().from(taskDeps).where(inArray(taskDeps.taskId, ids)).all();
  if (edges.length === 0) return out;
  const pre = new Map(
    db
      .select({ id: tasks.id, seq: tasks.seq, status: tasks.status, talk: tasks.talk })
      .from(tasks)
      .where(inArray(tasks.id, [...new Set(edges.map((e) => e.dependsOn))]))
      .all()
      .map((r) => [r.id, r])
  );
  const open = new Map<string, { since: string; on: number[] }>();
  for (const e of edges) {
    const p = pre.get(e.dependsOn);
    if (!p || settled(p) || p.seq === null) continue;
    const cur = open.get(e.taskId) ?? { since: "", on: [] };
    open.set(e.taskId, { since: e.createdAt > cur.since ? e.createdAt : cur.since, on: [...cur.on, p.seq].sort((a, b) => a - b) });
  }
  if (open.size === 0) return out;
  // 待ち始めた後に AI が書いた(コメント・報告・質問)物は、あなたの番に戻す。書いた中身を見落とさないように
  const spoke = new Set<string>();
  for (const [id, w] of open) {
    const said =
      db
        .select({ id: activityLog.id })
        .from(activityLog)
        .where(and(eq(activityLog.taskId, id), eq(activityLog.action, "comment"), like(activityLog.actor, "ai:%"), gt(activityLog.createdAt, w.since)))
        .get() ??
      db
        .select({ id: questions.id })
        .from(questions)
        .where(and(eq(questions.taskId, id), like(questions.askedBy, "ai:%"), gt(questions.createdAt, w.since)))
        .get();
    if (said) spoke.add(id);
  }
  for (const [id, w] of open) if (!spoke.has(id)) out.set(id, w);
  return out;
}

/**
 * あなたの番の数(サイドバー・ホーム・メニュー)。待っている物は数えず、別に数える。
 * あなたの番 = 選ぶ前の報告と、未回答の質問。報告にコメントで返し、AIの返事を待つ間の物は除く(#714)。
 * AI の画面で「あとで」にしまった物(#998)も、戻るまで数えない。しまった数は aside で別に返す。
 * night を付けると、夜の間に預かっている物(#1748)も数えない(人間の画面だけ)
 */
export function yourTurnCounts(now = Date.now(), opts: { night?: boolean } = {}): { review: number; questions: number; waiting: number; aside: number } {
  const turn = yourTurn(now, opts);
  return { ...turn, review: turn.review.length, questions: turn.questions.length };
}

/** 「あなたの番」に数えるタスク。questions は質問ごとなので、同じタスクが2回入る事がある */
export function yourTurn(now = Date.now(), opts: { night?: boolean } = {}): { review: string[]; questions: string[]; waiting: number; aside: number } {
  const night = opts.night ? nightView(now) : null;
  const reports = listUnreviewed().map((t) => t.id).filter((id) => !night?.held.has(id));
  // 未回答の質問は質問ごとに数える(重ねた質問は、その数だけ答える)。
  // 終わったタスクの質問は数えない。質問の一覧と AI の画面に出ないのに、数だけ残っていた(#1052)
  const asked = openQuestionTaskIds((id, by, at) => !!night && heldAtNight(night, id, by, at));
  const waiting = waitingItems([...new Set([...reports, ...asked])]);
  // 報告に返し、AIの返事を待っている物(#714)は、AIが返すまで あなたの番に数えない
  const replied = awaitingAiReply(reports);
  // 「あとで」にしまった物(#998)。手続きを待っている物は「待っている」の方で数える
  const aside = asideItems([...new Set([...reports, ...asked])], now);
  const counted = (id: string) => !waiting.has(id) && !aside.has(id);
  return {
    review: reports.filter((id) => counted(id) && !replied.has(id)),
    questions: asked.filter(counted),
    waiting: waiting.size,
    aside: new Set([...reports.filter((id) => !replied.has(id)), ...asked].filter((id) => aside.has(id) && !waiting.has(id))).size,
  };
}

/**
 * 待ちにする。title(新しい手続き)か ref(既にあるタスクの番号)のどちらかを渡す。
 * 手続きのタスクは自分の担当で作り、予定日・締切を付けられる(その日のホライズンとタイムラインに出る)
 */
export function waitOn(
  taskId: string,
  input: { title?: unknown; ref?: unknown; scheduledDate?: unknown; dueDate?: unknown },
  actor: Actor
): { task: Task; procedure: Task; created: boolean } | null {
  if (actor !== "human") throw new ValidationError("待ちにするのは人間だけです");
  const item = getTask(taskId);
  if (!item) return null;
  if (CLOSED.includes(item.status)) throw new ValidationError("終わったタスクは待ちにできません");
  const ref = typeof input.ref === "string" ? input.ref.trim() : "";
  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (!ref && !title) throw new ValidationError("何を待つかを書くか、待つタスクの番号を選んでください");
  if (title.length > 500) throw new ValidationError("待つ手続きは500文字まで");
  const date = (v: unknown, name: string) => {
    if (v === undefined || v === null || v === "") return undefined;
    if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new ValidationError(`${name}は YYYY-MM-DD で渡してください`);
    return v;
  };
  const scheduledDate = date(input.scheduledDate, "予定日");
  const dueDate = date(input.dueDate, "締切");

  return getDb().transaction(() => {
    let procedure: Task;
    let created = false;
    if (ref) {
      const found = resolveTaskRef(ref);
      if (!found) throw new ValidationError(`待つタスクが見つかりません: ${ref}`);
      if (found.id === item.id) throw new ValidationError("自分自身は待てません");
      if (CLOSED.includes(found.status)) throw new ValidationError(`#${found.seq} は終わっているので、待つ物になりません`);
      procedure = getTask(found.id)!;
    } else {
      procedure = createTask(
        {
          title,
          description: `#${item.seq}「${item.title}」が待っている手続き。終わったら完了にすると、#${item.seq} があなたの番に戻る`,
          status: "todo",
          assigneeType: "human",
          ...(scheduledDate ? { scheduledDate } : {}),
          ...(dueDate ? { dueDate } : {}),
          ...(item.project ? { project: item.project } : {}),
        },
        actor
      );
      created = true;
    }
    const current = prerequisitesOf(item.id).map((p) => p.id);
    setPrerequisites(item.id, [...new Set([...current, procedure.id])], actor);
    addComment(item.id, `⏳ #${procedure.seq}「${procedure.title}」を待つ。終わると、あなたの番に戻る`, actor, "note");
    return { task: getTask(item.id)!, procedure: getTask(procedure.id)!, created };
  });
}

/** 待つのをやめる。終わっていない前提を外し、あなたの番に戻す(終わった前提は記録として残す) */
export function stopWaiting(taskId: string, actor: Actor): Task | null {
  if (actor !== "human") throw new ValidationError("待つのをやめるのは人間だけです");
  const item = getTask(taskId);
  if (!item) return null;
  const pre = prerequisitesOf(item.id);
  if (!pre.some((p) => !p.resolved)) throw new ValidationError("待っている物がありません");
  setPrerequisites(item.id, pre.filter((p) => p.resolved).map((p) => p.id), actor);
  return getTask(item.id);
}
