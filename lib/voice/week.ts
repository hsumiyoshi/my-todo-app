import { inArray, sql } from "drizzle-orm";
import { getDb } from "../db";
import { tasks } from "../schema";
import { categoryLabel } from "@/components/voiceLabels";
import { getVoiceDb } from "./db";
import { jstDay } from "./store";
import type { VoiceWeek, VoiceWeekCounts } from "./model";

/**
 * 記録庫の週の集計に添える、聞き取りの数(#1203)。人間が案 C(数と、記録庫に渡す週の要点)を選んだ。
 * 週の集計は、どの AI も読む(lifelog_week)。そのため、全文・題名・要約・話し手は返さない。
 * 返すのは、日ごとの会話の数・録った時間・会話から作ったタスクの番号・Omi の分類ごとの件数と、
 * 聞き取りAIが月曜に書く「記録庫に渡す週の要点」(voice_digests の kind = share)だけ
 */

export const VOICE_WEEK_METHOD =
  "聞き取りの数え方: 録り始めた日(日本時間)で数える。録った時間は、会話の始まりから終わりまで。分類は Omi が会話に付けた物(Omi の要約が無い会話は「分類なし」)。タスクは、聞き取りAIが会話から作った物の番号";

/** Omi の分類が無い会話(話すそばの下書きなど) */
export const NO_KIND = "分類なし";

interface Row {
  started_at: string;
  last_at: string;
  task_ids: string | null;
  category: string | null;
}

const empty = (): VoiceWeekCounts => ({ conversations: 0, minutes: 0, tasks: [], kinds: {} });

/** 分類の名前。日本語の名前が無い分類は「その他」 */
function kindOf(category: string | null): string {
  if (!category) return NO_KIND;
  return categoryLabel(category) ?? "その他";
}

function ids(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** 件数の多い順(同じなら名前の順)に並べ直す */
const sortKinds = (k: Record<string, number>) => Object.fromEntries(Object.entries(k).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "ja")));

/**
 * その週(月曜から7日)の聞き取りの数。データベースは読むだけ(会話を閉じる処理も走らせない)。
 * Omi の会話に取り込んだ下書き(merged)は数えない(同じ話を2回数えない)
 */
export function voiceWeek(weekStart: string): VoiceWeek {
  const days = Array.from({ length: 7 }, (_, i) => new Date(Date.parse(`${weekStart}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10));
  const from = new Date(Date.parse(`${weekStart}T00:00:00+09:00`)).toISOString();
  const to = new Date(Date.parse(`${weekStart}T00:00:00+09:00`) + 7 * 86_400_000).toISOString();
  const rows = getVoiceDb().all<Row>(sql`SELECT c.started_at, c.last_at, c.task_ids, o.category
    FROM voice_conversations c LEFT JOIN voice_omi_summaries o ON o.omi_id = c.omi_id
    WHERE c.state != 'merged' AND c.started_at >= ${from} AND c.started_at < ${to}`);
  const allIds = [...new Set(rows.flatMap((r) => ids(r.task_ids)))];
  const seqOf = new Map<string, number>();
  if (allIds.length > 0) {
    for (const t of getDb().select({ id: tasks.id, seq: tasks.seq }).from(tasks).where(inArray(tasks.id, allIds)).all()) {
      if (t.seq != null) seqOf.set(t.id, t.seq);
    }
  }
  const refs = (set: Set<string>) => [...set].map((id) => ({ id, seq: seqOf.get(id)! })).sort((a, b) => a.seq - b.seq);
  const byDay = new Map(days.map((d) => [d, { ...empty(), ms: 0, ids: new Set<string>() }]));
  for (const r of rows) {
    const d = byDay.get(jstDay(r.started_at));
    if (!d) continue;
    d.conversations += 1;
    d.ms += Math.max(0, Date.parse(r.last_at) - Date.parse(r.started_at));
    const k = kindOf(r.category);
    d.kinds[k] = (d.kinds[k] ?? 0) + 1;
    for (const id of ids(r.task_ids)) if (seqOf.has(id)) d.ids.add(id);
  }
  const out = days.map((day) => {
    const d = byDay.get(day)!;
    return { day, conversations: d.conversations, minutes: Math.round(d.ms / 60_000), tasks: refs(d.ids), kinds: sortKinds(d.kinds) };
  });
  // 週の合計は、日ごとの数を足す(画面で日の列を足した数と合わせる)
  const total = empty();
  for (const d of out) {
    total.conversations += d.conversations;
    total.minutes += d.minutes;
    for (const [k, n] of Object.entries(d.kinds)) total.kinds[k] = (total.kinds[k] ?? 0) + n;
  }
  const allTasks = refs(new Set(out.flatMap((d) => d.tasks.map((t) => t.id))));
  const share = getVoiceDb().get<{ text: string; created_at: string }>(
    sql`SELECT text, created_at FROM voice_digests WHERE kind = 'share' AND period_start = ${weekStart}`,
  );
  return {
    days: out,
    total: { ...total, tasks: allTasks, kinds: sortKinds(total.kinds) },
    points: share ? { text: share.text, createdAt: share.created_at } : null,
    method: VOICE_WEEK_METHOD,
  };
}
