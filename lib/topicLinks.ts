/**
 * 分かれた話と、合流した話のつながり(#1744)。頭の地図の枝に、1行の文で出す。
 * - 分けた: create_task の split_from。両方のタスクに、相手の番号の記録を残す(AI が書き忘れない)
 * - 合流した: 報告の merged_from(#1743)
 */
import { and, inArray, notInArray, sql } from "drizzle-orm";
import { getDb } from "./db";
import { resolveTaskRef } from "./deps";
import { tasks, type TaskRow } from "./schema";
import { logActivity, SYSTEM_ACTOR } from "./tasks";
import { readTidy } from "./topicRules";

/** 分ける元のタスクを確かめる。作る前に呼ぶ(作った後に断ると、つながりの無いタスクが残る) */
export function parseSplitFrom(ref: unknown): { from: TaskRow | null } | { error: string } {
  if (ref === undefined || ref === null || ref === "") return { from: null };
  const from = resolveTaskRef(String(ref));
  return from ? { from } : { error: `split_from のタスクが見つかりません: ${String(ref)}` };
}

type Named = Pick<TaskRow, "id" | "seq" | "title">;

/** 分けた事を、両方のタスクに残す */
export function recordSplit(from: Named, made: Named) {
  logActivity(made.id, SYSTEM_ACTOR, "comment", { kind: "note", text: `🌿 #${from.seq}「${from.title}」から分けた話`, splitFrom: from.id });
  logActivity(from.id, SYSTEM_ACTOR, "comment", { kind: "note", text: `🌿 #${made.seq}「${made.title}」を、別の話に分けた` });
}

/** [前の話の id, 後の話の id, つながり方] */
type Link = [from: string, to: string, kind: "split" | "merge"];

/** つながりの全部。分けた・合流したは数が少ないので、まとめて読む */
export function topicLinks(): Link[] {
  const rows = getDb().all<{ task: string; detail: string }>(
    sql`SELECT task_id AS task, detail FROM activity_log WHERE action = 'comment' AND (detail LIKE '%"splitFrom":%' OR detail LIKE '%"merged":[%') AND json_valid(detail) ORDER BY id`
  );
  const out = new Map<string, Link>();
  /** 合流先ごとの、最後に渡された元のタスク(lib/tidy.ts の latest と同じ)。空の並びは「合流をやめた」 */
  const now = new Map<string, string[]>();
  for (const r of rows) {
    const d = JSON.parse(r.detail) as { kind?: string; splitFrom?: unknown; tidy?: unknown };
    if (d.kind === "note" && typeof d.splitFrom === "string") out.set(`${d.splitFrom} ${r.task}`, [d.splitFrom, r.task, "split"]);
    const { merged } = d.kind === "report" ? readTidy(d.tidy) : {};
    if (!merged) continue;
    now.set(r.task, merged);
    for (const m of merged) out.set(`${m} ${r.task}`, [m, r.task, "merge"]);
  }
  // 後の報告で外した元のタスクは、合流をやめた物。もう閉じた物は、合流し終えた話なので残す
  const gone = [...out.values()].filter(([from, to, kind]) => kind === "merge" && !now.get(to)?.includes(from)).map(([from]) => from);
  const open = new Set(
    gone.length
      ? getDb()
          .select({ id: tasks.id })
          .from(tasks)
          .where(and(inArray(tasks.id, gone), notInArray(tasks.status, ["done", "archived"])))
          .all()
          .map((t) => t.id)
      : []
  );
  return [...out.values()].filter(([from, to, kind]) => kind === "split" || now.get(to)!.includes(from) || !open.has(from));
}

/**
 * まとまりごとの、外の話とのつながりの文。groups はまとまりの key → 中のタスクの id。
 * 同じまとまりの中のつながりは出さない(葉の並びで見える)
 */
export function linkLines(groups: ReadonlyMap<string, ReadonlySet<string>>, links: readonly Link[] = topicLinks()): Map<string, string[]> {
  const ids = [...new Set(links.flatMap(([a, b]) => [a, b]))];
  const names = new Map(
    ids.length
      ? getDb()
          .select({ id: tasks.id, seq: tasks.seq })
          .from(tasks)
          .where(inArray(tasks.id, ids))
          .all()
          .map((t) => [t.id, `#${t.seq}`])
      : []
  );
  const out = new Map<string, string[]>();
  for (const [key, set] of groups) {
    const lines = links.flatMap(([from, to, kind]) => {
      const [a, b] = [names.get(from), names.get(to)];
      if (!a || !b || set.has(from) === set.has(to)) return [];
      if (kind === "split") return [set.has(to) ? `${a} から分かれた話` : `${b} の話が分かれた`];
      return [set.has(to) ? `${a} の話が合流した` : `${b} に合流した`];
    });
    if (lines.length) out.set(key, [...new Set(lines)]);
  }
  return out;
}
