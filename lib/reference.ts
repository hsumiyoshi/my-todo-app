import { asc, eq, sql } from "drizzle-orm";
import { getDb } from "./db";
import { referenceItems, referenceUses } from "./schema";
import type { Actor } from "./auth";
import { getTask, logActivity, ValidationError } from "./tasks";

/**
 * 逆引きリファレンス(仕事の節目で当てる型)。
 * 正は事業側の docs/reference.md。事業AIが直したら set_reference で丸ごと流し込む(ここで手で直さない)。
 * 画面は節目(着手・決める・AIへの依頼・行き詰まり・夜)にその場面の型を出し、
 * 当てた型を1行残す。空欄が続けば身に付いていない印(元の文書の使い方)
 */

export interface ReferenceItem {
  pattern: string;
  note: string;
  source?: string;
  url?: string;
  /** 当てた回数 */
  uses: number;
}
export interface ReferenceScene {
  no: number;
  title: string;
  /** 「こんなとき」 */
  when?: string;
  items: ReferenceItem[];
}

const LIMITS = { scenes: 20, items: 30, title: 60, when: 120, pattern: 120, note: 400, source: 200, url: 500 };
const META_KEY = "reference_updated";

function text(v: unknown, field: string, max: number, required = true): string | undefined {
  if (v === undefined || v === null || v === "") {
    if (required) throw new ValidationError(`${field} がありません`);
    return undefined;
  }
  if (typeof v !== "string") throw new ValidationError(`${field} は文字で渡してください`);
  const t = v.trim();
  if (required && !t) throw new ValidationError(`${field} がありません`);
  if (t.length > max) throw new ValidationError(`${field} は${max}文字までです`);
  return t || undefined;
}

/** 場面ごとの型と、当てた回数 */
export function getReference(): { scenes: ReferenceScene[]; updatedAt: string | null; updatedBy: string | null } {
  const db = getDb();
  const rows = db.select().from(referenceItems).orderBy(asc(referenceItems.scene), asc(referenceItems.sort)).all();
  const counts = new Map(
    db
      .select({ pattern: referenceUses.pattern, n: sql<number>`count(*)` })
      .from(referenceUses)
      .groupBy(referenceUses.pattern)
      .all()
      .map((r) => [r.pattern, Number(r.n)])
  );
  const scenes: ReferenceScene[] = [];
  for (const r of rows) {
    let sc = scenes.find((s) => s.no === r.scene);
    if (!sc) {
      sc = { no: r.scene, title: r.sceneTitle, ...(r.sceneWhen ? { when: r.sceneWhen } : {}), items: [] };
      scenes.push(sc);
    }
    sc.items.push({
      pattern: r.pattern,
      note: r.note,
      ...(r.source ? { source: r.source } : {}),
      ...(r.sourceUrl ? { url: r.sourceUrl } : {}),
      uses: counts.get(r.pattern) ?? 0,
    });
  }
  const meta = db.get<{ value: string } | undefined>(sql`SELECT value FROM meta WHERE key = ${META_KEY}`);
  const m = meta ? (JSON.parse(meta.value) as { at: string; by: string }) : null;
  return { scenes, updatedAt: m?.at ?? null, updatedBy: m?.by ?? null };
}

/** 丸ごと入れ替える。当てた記録は型の文言で数えるので、文言が同じ型は回数を引き継ぐ */
export function setReference(raw: unknown, actor: Actor): { scenes: number; items: number } {
  if (!Array.isArray(raw) || raw.length === 0) throw new ValidationError("scenes を1件以上の配列で渡してください");
  if (raw.length > LIMITS.scenes) throw new ValidationError(`場面は${LIMITS.scenes}件までです`);
  const rows: (typeof referenceItems.$inferInsert)[] = [];
  const seenScene = new Set<number>();
  for (const s of raw as Record<string, unknown>[]) {
    const no = s?.no;
    if (typeof no !== "number" || !Number.isInteger(no) || no < 1 || no > 99) throw new ValidationError("場面の no は 1〜99 の整数です");
    if (seenScene.has(no)) throw new ValidationError(`場面 ${no} が重なっています`);
    seenScene.add(no);
    const title = text(s.title, `場面${no}の title`, LIMITS.title)!;
    const when = text(s.when, `場面${no}の when`, LIMITS.when, false);
    const items = s.items;
    if (!Array.isArray(items) || items.length === 0) throw new ValidationError(`場面${no}の items を1件以上で渡してください`);
    if (items.length > LIMITS.items) throw new ValidationError(`場面${no}の型は${LIMITS.items}件までです`);
    items.forEach((it: Record<string, unknown>, i: number) => {
      const url = text(it?.url, `場面${no}の型${i + 1}の url`, LIMITS.url, false);
      if (url && !/^https?:\/\//.test(url)) throw new ValidationError(`場面${no}の型${i + 1}の url は http(s) で始めてください`);
      rows.push({
        scene: no,
        sceneTitle: title,
        sceneWhen: when ?? null,
        pattern: text(it?.pattern, `場面${no}の型${i + 1}の pattern`, LIMITS.pattern)!,
        note: text(it?.note, `場面${no}の型${i + 1}の note`, LIMITS.note)!,
        source: text(it?.source, `場面${no}の型${i + 1}の source`, LIMITS.source, false) ?? null,
        sourceUrl: url ?? null,
        sort: i,
      });
    });
  }
  const db = getDb();
  db.transaction((tx) => {
    tx.delete(referenceItems).run();
    for (const r of rows) tx.insert(referenceItems).values(r).run();
    tx.run(
      sql`INSERT OR REPLACE INTO meta (key, value) VALUES (${META_KEY}, ${JSON.stringify({ at: new Date().toISOString(), by: actor })})`
    );
  });
  return { scenes: seenScene.size, items: rows.length };
}

/**
 * 型を当てた記録を残す。タスクから当てた時は、タスクの履歴にも1行残す(後で読み返せるように)。
 * コメントにしないのは、AI担当のタスクで人間からの指示として扱われるため
 */
export function recordReferenceUse(scene: number, pattern: string, taskId: string | null, actor: Actor): { uses: number } {
  const db = getDb();
  const item = db.select().from(referenceItems).where(eq(referenceItems.pattern, pattern)).all().find((r) => r.scene === scene);
  if (!item) throw new ValidationError("その型はリファレンスにありません");
  if (taskId) {
    if (!getTask(taskId)) throw new ValidationError("タスクが見つかりません");
    logActivity(taskId, actor, "reference", { text: `🧭 当てた型: ${item.pattern}(場面${item.scene}: ${item.sceneTitle})` });
  }
  db.insert(referenceUses)
    .values({ scene, pattern: item.pattern, taskId: taskId ?? null, createdAt: new Date().toISOString(), createdBy: actor })
    .run();
  const n = db.get<{ n: number }>(sql`SELECT count(*) AS n FROM reference_uses WHERE pattern = ${item.pattern}`);
  return { uses: Number(n?.n ?? 0) };
}
