/**
 * 日付なしの仕分けの下書き(#1485)で、押した物をその場に残す決まり(35回目)。
 * 前は「このとおり」で箱が消え、次の箱の「このとおり」が指の下に来た。押し直すと、別の行き先が当たった
 * (「いつか」なら Backlog へ下がり、ホームから消える。取り消しは無い)。「外す」で行が消えた時も、次の行の「外す」が指の下に来た。
 * 当てた箱と外した行は、欄を閉じるまで同じ場所に、押せない形で残す。後から読んだ下書きは、その周りに並べる。
 * DB を読む物は import しない(端末の部品とユニットテストの両方で使う)
 */

export type TriageDest = "week" | "later" | "ai" | "drop";
/** 箱の並び(lib/clone/triage.ts の TRIAGE_DESTS と同じ順) */
export const TRIAGE_ORDER: TriageDest[] = ["week", "later", "ai", "drop"];

export interface TriageBucket<T> {
  dest: TriageDest;
  label: string;
  action: string;
  items: T[];
}
export interface ShownRow<T> {
  item: T;
  /** 押した後に残した行(当てた・外した)。押せない */
  held: "applied" | "skipped" | null;
}
export interface ShownBucket<T> {
  dest: TriageDest;
  label: string;
  action: string;
  rows: ShownRow<T>[];
  /** 当てた箱の一言(「3件に当てました」)。当てていない箱は null */
  done: string | null;
  /** 「このとおり」で当てる物(画面に出ていて、まだ押していない行) */
  live: T[];
}
export interface TriageHeld<T> {
  /** 当てた箱。押した時の見た目のまま残す */
  applied: Map<TriageDest, ShownBucket<T>>;
  /** 外した行(下書きの番号ごと)。押した時の箱の中の位置に残す */
  skipped: Map<number, { dest: TriageDest; label: string; action: string; index: number; item: T }>;
}

export const emptyHeld = <T>(): TriageHeld<T> => ({ applied: new Map(), skipped: new Map() });

/** 画面に出す箱。サーバーの今の下書き(current)に、押した後に残す物(held)を重ねる */
export function shownBuckets<T extends { draftId: number }>(current: TriageBucket<T>[], held: TriageHeld<T>): ShownBucket<T>[] {
  const out: ShownBucket<T>[] = [];
  for (const dest of TRIAGE_ORDER) {
    const lb = current.find((b) => b.dest === dest);
    const done = held.applied.get(dest);
    if (done) {
      out.push(done);
      // 当てた後に足された下書きは、当てた箱の下に別の箱で出す(当てた箱の位置は動かさない)
      const kept = new Set(done.rows.map((r) => r.item.draftId));
      const fresh = (lb?.items ?? []).filter((it) => !kept.has(it.draftId) && !held.skipped.has(it.draftId));
      if (lb && fresh.length > 0) out.push({ dest, label: lb.label, action: lb.action, rows: fresh.map((item) => ({ item, held: null })), done: null, live: fresh });
      continue;
    }
    const skippedHere = [...held.skipped.values()].filter((s) => s.dest === dest).sort((a, b) => a.index - b.index);
    if (!lb && skippedHere.length === 0) continue;
    const rows: ShownRow<T>[] = (lb?.items ?? []).filter((it) => !held.skipped.has(it.draftId)).map((item) => ({ item, held: null }));
    const live = rows.map((r) => r.item);
    for (const s of skippedHere) rows.splice(Math.min(s.index, rows.length), 0, { item: s.item, held: "skipped" });
    const head = lb ?? skippedHere[0];
    out.push({ dest, label: head.label, action: head.action, rows, done: null, live });
  }
  return out;
}

/** 「このとおり」を当てた後: その箱を、押した時の見た目のまま残す */
export function holdApplied<T>(held: TriageHeld<T>, bucket: ShownBucket<T>, note: string): TriageHeld<T> {
  const applied = new Map(held.applied);
  applied.set(bucket.dest, { ...bucket, rows: bucket.rows.map((r) => ({ item: r.item, held: r.held ?? "applied" })), done: note, live: [] });
  return { applied, skipped: held.skipped };
}

/** 「外す」の後: その行を、箱の中の同じ位置に残す */
export function holdSkipped<T extends { draftId: number }>(held: TriageHeld<T>, bucket: ShownBucket<T>, item: T): TriageHeld<T> {
  const index = bucket.rows.findIndex((r) => r.item.draftId === item.draftId);
  if (index < 0) return held;
  const skipped = new Map(held.skipped);
  skipped.set(item.draftId, { dest: bucket.dest, label: bucket.label, action: bucket.action, index, item });
  return { applied: held.applied, skipped };
}
