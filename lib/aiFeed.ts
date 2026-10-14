import { and, eq, gte, inArray, ne, sql } from "drizzle-orm";
import { getDb } from "./db";
import { activityLog, questions, tasks } from "./schema";
import { DEFAULT_AI_ALIASES, getAiAliases } from "./aliases";
import { toApi, type Task } from "./tasks";

/**
 * AI画面(/ai)の材料: 呼び名のあるAIごとに、最近のやりとりをタスク単位で並べる(#196)。
 * Desktop で3人のAIを並べて使っていた形を、アプリの中で再現する。
 * やりとり = 人間の依頼(人間が起票した名指しタスクの題名と説明)・コメント・完了報告・質問と回答・差し戻し
 */

export type FeedKind = "request" | "comment" | "report" | "question" | "reject";

export interface FeedMessage {
  key: string;
  /** "human" か "ai:<セッション名>" */
  actor: string;
  kind: FeedKind;
  text: string;
  at: string;
  /** kind=question の時だけ */
  question?: { id: number; options: string[]; answer: string | null };
}

export interface FeedThread {
  task: Task;
  /** 古い順。最後の MAX_MESSAGES 件 */
  messages: FeedMessage[];
  /** 省いた古いやりとりの数 */
  earlier: number;
  lastAt: string;
  /** AIの最後の発言の時刻(未読の判定に使う) */
  lastAiAt: string | null;
  openQuestionId: number | null;
  /** AIが完了にして、人間がまだ検収していない */
  needsReview: boolean;
}

export interface FeedColumn {
  id: string;
  label: string;
  /** 「頼む」欄で作るタスクに付けるプロジェクト(このAIへの名指しで一番多い物) */
  project: string | null;
  threads: FeedThread[];
}

export const FEED_DAYS = 21;
export const MAX_THREADS = 25;
export const MAX_MESSAGES = 4;

/** 画面に出すAIの並び。既定の3人は 事業・プライベート・開発 の順、ほかは後ろ */
export function feedAis(): { id: string; label: string }[] {
  const aliases = getAiAliases();
  const order = ["claude-code:haruki", "claude-code:private", "claude-code:app-dev"].filter((id) => id in DEFAULT_AI_ALIASES);
  const ids = Object.keys(aliases).sort((a, b) => rank(order, a) - rank(order, b) || a.localeCompare(b));
  return ids.map((id) => ({ id, label: aliases[id] }));
}
const rank = (order: string[], id: string) => (order.includes(id) ? order.indexOf(id) : order.length);

function parseDetail(detail: string | null): { text?: string; kind?: string } {
  try {
    const v = JSON.parse(detail ?? "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

function parseOptions(raw: string | null): string[] {
  try {
    const v = JSON.parse(raw ?? "[]");
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

/** このAIへの名指しで一番多いプロジェクト(直近90日)。無ければ null */
function homeProject(aiId: string, now: number): string | null {
  const since = new Date(now - 90 * 86_400_000).toISOString();
  const row = getDb()
    .select({ project: tasks.project, n: sql<number>`count(*)` })
    .from(tasks)
    .where(and(eq(tasks.assigneeId, aiId), sql`${tasks.project} IS NOT NULL`, gte(tasks.createdAt, since)))
    .groupBy(tasks.project)
    .orderBy(sql`count(*) DESC`)
    .limit(1)
    .get();
  return row?.project ?? null;
}

/** 1人のAIの列。now はテストで時刻を固定するため */
export function aiFeedColumn(aiId: string, label: string, now = Date.now()): FeedColumn {
  const db = getDb();
  const since = new Date(now - FEED_DAYS * 86_400_000).toISOString();
  const actor = `ai:${aiId}`;
  const ids = new Set<string>();
  // このAIが書いた・聞いた物
  for (const r of db
    .select({ id: activityLog.taskId })
    .from(activityLog)
    .where(and(eq(activityLog.actor, actor), eq(activityLog.action, "comment"), gte(activityLog.createdAt, since)))
    .all())
    ids.add(r.id);
  for (const r of db.select({ id: questions.taskId }).from(questions).where(and(eq(questions.askedBy, actor), gte(questions.createdAt, since))).all())
    ids.add(r.id);
  // 人間がこのAIに頼んだ物(返事がまだでも、頼んだことが見えるように)と、人間がコメントした名指しの物
  for (const r of db
    .select({ id: tasks.id })
    .from(tasks)
    .where(and(eq(tasks.assigneeId, aiId), eq(tasks.createdBy, "human"), gte(tasks.createdAt, since)))
    .all())
    ids.add(r.id);
  for (const r of db
    .select({ id: activityLog.taskId })
    .from(activityLog)
    .innerJoin(tasks, eq(tasks.id, activityLog.taskId))
    .where(and(eq(tasks.assigneeId, aiId), eq(activityLog.actor, "human"), eq(activityLog.action, "comment"), gte(activityLog.createdAt, since)))
    .all())
    ids.add(r.id);

  const list = ids.size ? db.select().from(tasks).where(and(inArray(tasks.id, [...ids]), ne(tasks.status, "archived"))).all() : [];
  const threads: FeedThread[] = [];
  for (const row of list) {
    const msgs: FeedMessage[] = [];
    if (row.createdBy === "human" && row.assigneeType === "ai") {
      msgs.push({ key: "req", actor: "human", kind: "request", text: row.description?.trim() ? `${row.title}\n\n${row.description.trim()}` : row.title, at: row.createdAt });
    }
    for (const c of db
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.taskId, row.id), eq(activityLog.action, "comment")))
      .all()) {
      if (c.actor === "system") continue;
      const d = parseDetail(c.detail);
      // 回答は質問の欄に添えて出す。取り下げ・台帳の注記は、やりとりではないので出さない
      if (d.kind === "answer" || d.kind === "withdraw" || d.kind === "note") continue;
      const kind: FeedKind = d.kind === "report" ? "report" : d.kind === "reject" ? "reject" : "comment";
      msgs.push({ key: `c${c.id}`, actor: c.actor, kind, text: String(d.text ?? ""), at: c.createdAt });
    }
    let openQuestionId: number | null = null;
    for (const q of db.select().from(questions).where(eq(questions.taskId, row.id)).all()) {
      if (!q.answeredAt) openQuestionId = q.id;
      msgs.push({
        key: `q${q.id}`,
        actor: q.askedBy,
        kind: "question",
        text: q.text,
        at: q.createdAt,
        question: { id: q.id, options: parseOptions(q.options), answer: q.answeredAt ? q.answer : null },
      });
    }
    if (!msgs.length) continue;
    // 同じ時刻なら依頼を先に置く(起票と同じ瞬間に書かれたコメントより前)
    msgs.sort((a, b) => a.at.localeCompare(b.at) || Number(b.kind === "request") - Number(a.kind === "request") || a.key.localeCompare(b.key));
    const ai = msgs.filter((m) => m.actor.startsWith("ai:"));
    threads.push({
      task: toApi(row),
      messages: msgs.slice(-MAX_MESSAGES),
      earlier: Math.max(0, msgs.length - MAX_MESSAGES),
      lastAt: msgs[msgs.length - 1].at,
      lastAiAt: ai.length ? ai[ai.length - 1].at : null,
      openQuestionId,
      needsReview: row.status === "done" && !!row.completedBy?.startsWith("ai:") && !row.reviewedAt,
    });
  }
  threads.sort((a, b) => b.lastAt.localeCompare(a.lastAt));
  return { id: aiId, label, project: homeProject(aiId, now), threads: threads.slice(0, MAX_THREADS) };
}

export function aiFeed(now = Date.now()): FeedColumn[] {
  return feedAis().map(({ id, label }) => aiFeedColumn(id, label, now));
}
