import { inArray } from "drizzle-orm";
import { getDb } from "./db";
import { tasks } from "./schema";
import { splitTaskRefs } from "./taskRefs";

/**
 * 文の中のタスクの番号(#633)の、題名と ID(#1429)。
 * 秘書からの質問は「#952 の件」のように番号で書く。人間は番号だけでは中身を思い出せず、
 * タスクを自分で開かないと答えられなかった。人間の画面に返す時、番号の題名を添える
 * (番号を押して開く時も、ID があれば引き直さずに開ける)。
 * 人間だけが読む口(GET /api/chat・/api/clone/asks)で使う。AI も読む口(/api/tasks/ref)は ID と番号だけのまま
 */

/** 1回で引く番号の数の上限。質問の文は短いので、超えるのは誤りか作り過ぎ */
export const REF_TITLES_MAX = 30;

export type RefTitles = Record<string, { id: string; title: string }>;

/** 文たちに出てくるタスクの番号の、題名と ID。見つからない番号(消したタスク)は入れない */
export function refTitles(texts: string[]): RefTitles {
  const seqs: number[] = [];
  for (const t of texts) {
    for (const p of splitTaskRefs(t)) if (p.seq !== null && !seqs.includes(p.seq)) seqs.push(p.seq);
  }
  if (seqs.length === 0) return {};
  const rows = getDb()
    .select({ id: tasks.id, seq: tasks.seq, title: tasks.title })
    .from(tasks)
    .where(inArray(tasks.seq, seqs.slice(0, REF_TITLES_MAX)))
    .all();
  return Object.fromEntries(rows.map((r) => [String(r.seq), { id: r.id, title: r.title }]));
}

/** 秘書からの質問に、文(text)と聞く訳(why)の番号の題名を添える。まとめて1回で引く */
export function withRefTitles<T extends { text: string; why: string }>(items: T[]): (T & { refs: RefTitles })[] {
  const all = refTitles(items.flatMap((a) => [a.text, a.why]));
  return items.map((a) => {
    const refs: RefTitles = {};
    for (const p of [...splitTaskRefs(a.text), ...splitTaskRefs(a.why)]) {
      if (p.seq !== null && all[String(p.seq)]) refs[String(p.seq)] = all[String(p.seq)];
    }
    return { ...a, refs };
  });
}
