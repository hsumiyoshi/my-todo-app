import { asc, eq, sql } from "drizzle-orm";
import { getDb } from "./db";
import { referenceItems, referenceUses } from "./schema";
import type { Actor } from "./auth";
import { getTask, logActivity, ValidationError } from "./tasks";

/**
 * 逆引きリファレンス(仕事の節目で当てる型)。
 * アプリのデータベースが正(2026-10-08 に事業側の docs/reference.md を廃止した)。
 * 読むのは get_reference、直すのは set_reference(1件だけなら merge)。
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

type Row = typeof referenceItems.$inferInsert;

/**
 * 渡された場面を検める。merge の時は、すでにある場面の title を省ける
 * (省いた場面は title を "" で返し、書き込む側が今の名前を使う)
 */
function parseScenes(raw: unknown, merge: boolean, known: Set<number>): { no: number; title: string; when?: string; rows: Row[] }[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new ValidationError("scenes を1件以上の配列で渡してください");
  if (raw.length > LIMITS.scenes) throw new ValidationError(`場面は${LIMITS.scenes}件までです`);
  const out: { no: number; title: string; when?: string; rows: Row[] }[] = [];
  for (const s of raw as Record<string, unknown>[]) {
    const no = s?.no;
    if (typeof no !== "number" || !Number.isInteger(no) || no < 1 || no > 99) throw new ValidationError("場面の no は 1〜99 の整数です");
    if (out.some((o) => o.no === no)) throw new ValidationError(`場面 ${no} が重なっています`);
    const title = text(s.title, `場面${no}の title`, LIMITS.title, !(merge && known.has(no))) ?? "";
    const when = text(s.when, `場面${no}の when`, LIMITS.when, false);
    const items = s.items;
    if (!Array.isArray(items) || items.length === 0) throw new ValidationError(`場面${no}の items を1件以上で渡してください`);
    if (items.length > LIMITS.items) throw new ValidationError(`場面${no}の型は${LIMITS.items}件までです`);
    const rows: Row[] = [];
    items.forEach((it: Record<string, unknown>, i: number) => {
      const url = text(it?.url, `場面${no}の型${i + 1}の url`, LIMITS.url, false);
      if (url && !/^https?:\/\//.test(url)) throw new ValidationError(`場面${no}の型${i + 1}の url は http(s) で始めてください`);
      const pattern = text(it?.pattern, `場面${no}の型${i + 1}の pattern`, LIMITS.pattern)!;
      if (rows.some((r) => r.pattern === pattern)) throw new ValidationError(`場面${no}に同じ型が2つあります: ${pattern}`);
      rows.push({
        scene: no,
        sceneTitle: title,
        sceneWhen: when ?? null,
        pattern,
        note: text(it?.note, `場面${no}の型${i + 1}の note`, LIMITS.note)!,
        source: text(it?.source, `場面${no}の型${i + 1}の source`, LIMITS.source, false) ?? null,
        sourceUrl: url ?? null,
        sort: i,
      });
    });
    out.push({ no, title, ...(when ? { when } : {}), rows });
  }
  return out;
}

/**
 * 型を書き込む。当てた記録は型の文言で数えるので、文言が同じ型は回数を引き継ぐ。
 * - 既定(merge なし): 丸ごと入れ替える。渡さなかった場面・型は消える。
 *   すでにある型が減る時は replaceAll を付けた時だけ通す(merge の付け忘れで、1回の呼び出しで全部の型が消えた)
 * - merge: 渡した型だけを足す・直す。同じ場面に同じ文言の型があれば一言・出典を書き換え、無ければ末尾に足す。
 *   渡さなかった場面・型はそのまま残す(1件だけ直す時に、他を消す事故を防ぐ)
 */
export function setReference(
  raw: unknown,
  actor: Actor,
  opts: { merge?: boolean; replaceAll?: boolean } = {}
): { scenes: number; items: number; added?: number; updated?: number; removed?: number } {
  const db = getDb();
  const existing = db.select().from(referenceItems).orderBy(asc(referenceItems.scene), asc(referenceItems.sort)).all();
  const known = new Set(existing.map((r) => r.scene));
  const parsed = parseScenes(raw, opts.merge === true, known);
  const stamp = sql`INSERT OR REPLACE INTO meta (key, value) VALUES (${META_KEY}, ${JSON.stringify({ at: new Date().toISOString(), by: actor })})`;
  if (!opts.merge) {
    const rows = parsed.flatMap((p) => p.rows);
    const kept = new Set(rows.map((r) => `${r.scene}\u0000${r.pattern}`));
    const removed = existing.filter((r) => !kept.has(`${r.scene}\u0000${r.pattern}`)).length;
    if (removed > 0 && !opts.replaceAll) {
      throw new ValidationError(
        `merge を付けずに渡すと、渡さなかった型${removed}件(今は${existing.length}件)が消えます。` +
          "1件だけ足す・直すなら merge: true を、丸ごと入れ替えるなら replace_all: true を付けてください"
      );
    }
    db.transaction((tx) => {
      tx.delete(referenceItems).run();
      for (const r of rows) tx.insert(referenceItems).values(r).run();
      tx.run(stamp);
    });
    return { scenes: parsed.length, items: rows.length, removed };
  }
  // merge: 書き込んだ後の件数が上限を超えないかを先に確かめる
  const sceneNos = new Set([...known, ...parsed.map((p) => p.no)]);
  if (sceneNos.size > LIMITS.scenes) throw new ValidationError(`場面は${LIMITS.scenes}件までです`);
  let added = 0;
  let updated = 0;
  const plan: { insert: Row[]; update: { id: number; row: Row }[]; scene: { no: number; title: string; when: string | null | undefined }[] } = {
    insert: [],
    update: [],
    scene: [],
  };
  for (const p of parsed) {
    const cur = existing.filter((r) => r.scene === p.no);
    const title = p.title || cur[0]?.sceneTitle || "";
    // when は渡した時だけ書き換える
    const when = p.when !== undefined ? p.when : cur[0]?.sceneWhen ?? null;
    let sort = cur.reduce((m, r) => Math.max(m, r.sort), -1) + 1;
    const fresh = p.rows.filter((r) => !cur.some((c) => c.pattern === r.pattern)).length;
    if (cur.length + fresh > LIMITS.items) throw new ValidationError(`場面${p.no}の型は${LIMITS.items}件までです`);
    for (const r of p.rows) {
      const hit = cur.find((c) => c.pattern === r.pattern);
      const row = { ...r, sceneTitle: title, sceneWhen: when };
      if (hit) {
        plan.update.push({ id: hit.id, row: { ...row, sort: hit.sort } });
        updated++;
      } else {
        plan.insert.push({ ...row, sort: sort++ });
        added++;
      }
    }
    plan.scene.push({ no: p.no, title, when });
  }
  db.transaction((tx) => {
    for (const u of plan.update)
      tx.update(referenceItems)
        .set({ note: u.row.note, source: u.row.source, sourceUrl: u.row.sourceUrl })
        .where(eq(referenceItems.id, u.id))
        .run();
    for (const r of plan.insert) tx.insert(referenceItems).values(r).run();
    // 場面の名前・こんなときは、その場面のすべての型にそろえる
    for (const s of plan.scene)
      tx.update(referenceItems).set({ sceneTitle: s.title, sceneWhen: s.when ?? null }).where(eq(referenceItems.scene, s.no)).run();
    tx.run(stamp);
  });
  const total = db.get<{ n: number }>(sql`SELECT count(*) AS n FROM reference_items`);
  return { scenes: sceneNos.size, items: Number(total?.n ?? 0), added, updated };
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
