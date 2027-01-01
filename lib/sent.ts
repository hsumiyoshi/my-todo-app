/**
 * 人間が「AI に送る」で書いた文(#1792)の、記録の読み方。
 * 送った文は、送り先(to)の付いたふつうのコメントで残る。担当・状態は、送った時でなく、AI が作業を始めた時に変わる
 */
import { sql } from "drizzle-orm";
import { getDb } from "./db";
import { aiFamilyRoot } from "./aliases";
import { movesToAi, type SendTask } from "./sendRules";
import type { Talk } from "./talk";
import { textForAi } from "./pen";

const root = (actor: string) => aiFamilyRoot(actor.startsWith("ai:") ? actor : `ai:${actor}`).slice(3);

/** 担当が AI に変わる物: take = 人間の担当 → AI、reopen = 完了から戻す */
export type SentCall = "take" | "reopen";

/** at の後に、人間が担当か状態を動かしたか。動かしていれば、送った文より、その操作を先にする。talk: 話の続きと、質問への答えで動いた物は除く(#1816) */
function movedByHuman(taskId: string, at: string, talk: boolean): boolean {
  const auto = talk ? sql`AND detail NOT LIKE '%"reason":"talk"%' AND detail NOT LIKE '%"reason":"answer"%'` : sql``;
  return !!getDb().get(
    sql`SELECT 1 AS n FROM activity_log WHERE task_id = ${taskId} AND actor = 'human' AND created_at > ${at} ${auto}
        AND (action = 'status_change' OR (action = 'update' AND (detail LIKE '%"assigneeId"%' OR detail LIKE '%"assigneeType"%'))) LIMIT 1`
  );
}

/**
 * この AI が作業を始める時に、担当と状態を変えてよいか。人間が最後に、この AI あてに送っていた時だけ。
 * 送った文が、質問なのか作業の頼みなのかは、読んだ AI が決める(答えるだけなら、着手しない)
 */
export function sentCall(t: SendTask & { id: string; completedAt?: string | null; talk?: Talk | null }, actor: string): SentCall | null {
  if (!actor.startsWith("ai:")) return null;
  // 完了した後のやり取りの途中(#1816)は、もう Todo に戻っている。作業を始める時に担当が変わるのは、完了のままの物と同じ
  const kind: SentCall | null = t.status === "done" || t.talk ? "reopen" : movesToAi(t) ? "take" : null;
  if (!kind) return null;
  const at = sentAt(t.id, root(actor));
  if (!at || movedByHuman(t.id, at, !!t.talk)) return null;
  return kind === "reopen" && at <= ((t.talk ?? t).completedAt ?? "") ? null : kind;
}

/** 人間が、この AI あてに、since より後に送ったか */
export const sentSince = (taskId: string, actor: string, since: string): boolean => (sentAt(taskId, root(actor)) ?? "") > since;

/** 人間が、この AI あてに最後に送った時刻 */
function sentAt(taskId: string, to: string): string | null {
  const rows = getDb().all<{ detail: string; at: string }>(
    sql`SELECT detail, created_at AS at FROM activity_log WHERE task_id = ${taskId} AND action = 'comment' AND actor = 'human' AND detail LIKE '%"to":"%' ORDER BY created_at DESC, id DESC`
  );
  return rows.find((r) => sentDetail(r.detail)?.to === to)?.at ?? null;
}

/** 送り先の付いた、ふつうのコメントか。答え・差し戻しなどの種類の付いた物は見ない */
function sentDetail(raw: string): { to: string; text: string; cross: boolean } | null {
  try {
    const d = JSON.parse(raw) as { to?: unknown; text?: unknown; kind?: unknown; cross?: unknown };
    return typeof d.to === "string" && d.to && !d.kind ? { to: root(d.to), text: textForAi(d), cross: d.cross === true } : null;
  } catch {
    return null;
  }
}

export interface PendingSend {
  taskId: string;
  to: string;
  /** AI の担当のタスクで、担当でない AI あてに送った */
  cross: boolean;
  /** 最後に送った時刻と文。texts は、返していない文の全部(古い順) */
  at: string;
  text: string;
  texts: string[];
  /** texts と同じ並びの、送った時刻 */
  ats: string[];
}

/**
 * 送った文のうち、送り先の AI がまだ返していない物。送り先ごとに見る。
 * 会話の最後の1件だけで見ると、ほかの AI が後から書いた時に、返事の無い文が一覧から消える(人間は届いたと思っている)。
 * 返した事に数えるのは、送り先の AI(作業用の子も)のコメント・報告・「読みました」・質問。
 * 担当の AI あての物は、ふつうの返信待ち(lib/tasks.ts の listNeedsResponse)が扱うので、ここには入れない
 */
export function pendingSends(taskId?: string): PendingSend[] {
  const db = getDb();
  const only = taskId ? sql`AND a.task_id = ${taskId}` : sql``;
  const sent = db.all<{ id: number; taskId: string; detail: string; at: string; ai: number }>(
    sql`SELECT a.id AS id, a.task_id AS taskId, a.detail AS detail, a.created_at AS at, (t.assignee_type = 'ai' AND t.status <> 'done' AND t.talk IS NULL) AS ai
        FROM activity_log a JOIN tasks t ON t.id = a.task_id
        WHERE a.action = 'comment' AND a.actor = 'human' AND a.detail LIKE '%"to":"%' ${only}
          AND t.status <> 'archived' AND (t.status <> 'done' OR a.created_at > COALESCE(t.completed_at, ''))
          AND (t.talk IS NULL OR a.created_at > COALESCE(json_extract(t.talk, '$.completedAt'), ''))
          -- 答えを待たずに、人間が完了に戻した物(#1816)。もう答えは要らない。残すと、閉じたタスクに答えが届き、誰も気付かない。
          -- 後でまた送った時も、前の文は戻さない。完了を取り消した時だけ、また待つ
          AND NOT EXISTS (SELECT 1 FROM activity_log c WHERE c.task_id = a.task_id AND c.id > a.id AND c.actor = 'human'
            AND c.action = 'status_change' AND c.detail LIKE '%"to":"done"%' AND c.detail LIKE '%"talk":true%'
            AND NOT EXISTS (SELECT 1 FROM activity_log u WHERE u.task_id = c.task_id AND u.id > c.id AND u.action = 'status_change' AND json_extract(u.detail, '$.undoOf') = c.id))
        ORDER BY a.created_at, a.id`
  );
  const groups = new Map<string, PendingSend & { rows: { id: number; at: string; text: string }[] }>();
  for (const r of sent) {
    const d = sentDetail(r.detail);
    if (!d || (r.ai && !d.cross)) continue;
    const key = `${r.taskId} ${d.to}`;
    const g = groups.get(key) ?? { taskId: r.taskId, to: d.to, cross: d.cross, at: r.at, text: d.text, texts: [], ats: [], rows: [] };
    g.rows.push({ id: r.id, at: r.at, text: d.text });
    groups.set(key, g);
  }
  if (!groups.size) return [];
  const ids = sql.join([...new Set([...groups.values()].map((g) => g.taskId))].map((x) => sql`${x}`), sql`, `);
  const heard = db.all<{ id: number; taskId: string; actor: string; at: string }>(
    sql`SELECT id, task_id AS taskId, actor, created_at AS at FROM activity_log
        WHERE task_id IN (${ids}) AND action = 'comment' AND actor LIKE 'ai:%' AND NOT (json_valid(detail) AND COALESCE(json_extract(detail, '$.kind'), '') = 'note')
        UNION ALL SELECT 0 AS id, task_id AS taskId, asked_by AS actor, created_at AS at FROM questions WHERE task_id IN (${ids})`
  );
  const out: PendingSend[] = [];
  for (const { rows, ...g } of groups.values()) {
    const mine = heard.filter((h) => h.taskId === g.taskId && h.actor.startsWith("ai:") && root(h.actor) === g.to);
    const left = rows.filter((r) => !mine.some((h) => h.at > r.at || (h.at === r.at && h.id > r.id)));
    if (!left.length) continue;
    const last = left[left.length - 1];
    out.push({ ...g, at: last.at, text: last.text, texts: left.map((r) => r.text), ats: left.map((r) => r.at) });
  }
  return out;
}

/** このタスクで、この AI の返事を待っている送り物。無ければ null */
export const pendingFor = (taskId: string, actor: string): PendingSend | null =>
  actor.startsWith("ai:") ? (pendingSends(taskId).find((p) => p.to === root(actor)) ?? null) : null;

/** 送り先の名前(作業用の子でなく、受付の親の名前で担当にする) */
export const sentOwner = (actor: string): string => root(actor);

/** 今の担当が、送った文で AI に変わった物か。1回で自分に戻せるようにし、AI が止まった時も人間に戻す */
export function takenBySend(taskId: string): boolean {
  const r = getDb().get<{ sent: number | null; actor: string } | undefined>(
    sql`SELECT json_extract(detail, '$.sent') AS sent, actor FROM activity_log
        WHERE task_id = ${taskId} AND action = 'update' AND json_valid(detail) AND (json_type(detail, '$.assigneeId') IS NOT NULL OR json_type(detail, '$.assigneeType') IS NOT NULL)
        ORDER BY created_at DESC, id DESC LIMIT 1`
  );
  return !!r?.sent && r.actor.startsWith("ai:");
}
