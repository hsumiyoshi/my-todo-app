import { sql } from "drizzle-orm";
import { ValidationError } from "../tasks";
import { canReadVoice } from "./access";
import { getVoiceDb } from "./db";
import { HANDOFF_LABELS, HANDOFF_MAX, type HandoffArea, type VoiceHandoff } from "./model";
import { jstDay, shareProblem } from "./store";

/**
 * 持ち場ごとの短い引き継ぎ(#1202 の「その2」)。人間は、3つの AI の意見から「その1とその2」を選んだ。
 * - 聞き取りAIが毎朝、1日のまとめと一緒に「事業AIへ」「開発AIへ」を0〜3行ずつ書く
 * - 事業AIと開発AI(と、それぞれの作業用の子)は、自分宛ての分だけを読める。まとめと全文は、開発AIは読めない(事業AIは記録庫の週の報告のために読む。#1422)
 * - 人の名前・取引先の名前・金額・番号・家族の話・本業の話は書かない(#1203 の記録庫に渡す週の要点と同じ決まり)
 */

export const NO_HANDOFF_ACCESS = "聞き取りからの引き継ぎは、事業AI と開発AI(と、その作業用の子)が、自分宛ての分だけ読めます";

/** 宛先の名前。作業用の子は「親の名前-札」と名乗る(#814 の C) */
const AREA_OF: [string, HandoffArea][] = [
  ["ai:claude-code:haruki", "business"],
  ["ai:claude-code:app-dev", "dev"],
];

/** 名乗りから、読める宛先を決める。宛先の無い AI は null */
export function handoffAreaOf(actor: string): HandoffArea | null {
  for (const [name, area] of AREA_OF) if (actor === name || actor.startsWith(`${name}-`)) return area;
  return null;
}

interface Row {
  day: string;
  area: HandoffArea;
  text: string;
  created_at: string;
  read_at: string | null;
}
const toHandoff = (r: Row): VoiceHandoff => ({ day: r.day, area: r.area, text: r.text, createdAt: r.created_at, readAt: r.read_at });

function areaOf(v: unknown): HandoffArea {
  if (v !== "business" && v !== "dev") throw new ValidationError("area は business(事業AIへ)か dev(開発AIへ)で送ってください");
  return v;
}

/** 書いた引き継ぎを確かめる。行の数・長さ・金額と長い番号 */
export function checkHandoff(text: unknown): string {
  if (typeof text !== "string" || text.trim() === "") throw new ValidationError("引き継ぎを書いてください。書く事が無い日は、書かなくてよいです");
  const body = text.trim();
  if (body.length > HANDOFF_MAX.chars) throw new ValidationError(`引き継ぎは${HANDOFF_MAX.chars}字までです`);
  const lines = body.split("\n").filter((l) => l.trim() !== "").length;
  if (lines > HANDOFF_MAX.lines) throw new ValidationError(`引き継ぎは${HANDOFF_MAX.lines}行までです`);
  const problem = shareProblem(body);
  if (problem) throw new ValidationError(`引き継ぎは、宛先の AI が読みます。${problem}を書かずに、書き直してください`);
  return body;
}

/** 聞き取りAI(とプライベートAI)が書く。同じ日・同じ宛先は書き直し、読んだ印を消す */
export function addHandoff(input: { day?: unknown; area?: unknown; text?: unknown }, actor: string, now = new Date()): VoiceHandoff {
  const day = typeof input.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(input.day) && !Number.isNaN(Date.parse(`${input.day}T00:00:00Z`)) ? input.day : null;
  if (!day) throw new ValidationError("day は YYYY-MM-DD で送ってください(会話の日)");
  const area = areaOf(input.area);
  const body = checkHandoff(input.text);
  getVoiceDb().run(sql`INSERT INTO voice_handoffs (day, area, text, created_by, created_at, read_at)
    VALUES (${day}, ${area}, ${body}, ${actor}, ${now.toISOString()}, NULL)
    ON CONFLICT(day, area) DO UPDATE SET text = excluded.text, created_by = excluded.created_by, created_at = excluded.created_at, read_at = NULL`);
  return toHandoff(getVoiceDb().get<Row>(sql`SELECT * FROM voice_handoffs WHERE day = ${day} AND area = ${area}`)!);
}

/** その日の引き継ぎ(1日のまとめを書く材料に添える) */
export function handoffsOf(day: string): Record<HandoffArea, string | null> {
  const rows = getVoiceDb().all<Row>(sql`SELECT * FROM voice_handoffs WHERE day = ${day}`);
  return { business: rows.find((r) => r.area === "business")?.text ?? null, dev: rows.find((r) => r.area === "dev")?.text ?? null };
}

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * 宛先の AI が読む。新しい日から。peek でなければ、まだ読んでいない物に読んだ印を付ける。
 * 宛先は名乗りで決まり、ほかの宛先は読めない。聞き取りAIとプライベートAIは、area を選んで読める
 */
export function readHandoffs(actor: string, input: { area?: unknown; days?: unknown; peek?: unknown }, now = new Date()) {
  const own = handoffAreaOf(actor);
  const area = own ?? (canReadVoice(actor) ? areaOf(input.area) : null);
  if (!area) throw new ValidationError(NO_HANDOFF_ACCESS);
  const days = input.days === undefined ? 7 : Number(input.days);
  if (!Number.isInteger(days) || days < 1 || days > 31) throw new ValidationError("days は1〜31で送ってください");
  const from = addDays(jstDay(now.toISOString()), -(days - 1));
  const rows = getVoiceDb().all<Row>(sql`SELECT * FROM voice_handoffs WHERE area = ${area} AND day >= ${from} ORDER BY day DESC`);
  const handoffs = rows.map((r) => ({ ...toHandoff(r), unread: r.read_at === null }));
  // 読んだ印は宛先の AI が読んだ時だけ付ける(聞き取りAIの見直しや、見張りののぞき見では付けない)
  if (input.peek !== true && own) {
    getVoiceDb().run(sql`UPDATE voice_handoffs SET read_at = ${now.toISOString()} WHERE area = ${area} AND day >= ${from} AND read_at IS NULL`);
  }
  return { area, label: HANDOFF_LABELS[area], handoffs };
}

/** 人間の画面(聞き取り)に出す。新しい日から */
export function listHandoffs(days = 14, now = new Date()): VoiceHandoff[] {
  const from = addDays(jstDay(now.toISOString()), -(Math.min(Math.max(days, 1), 60) - 1));
  return getVoiceDb()
    .all<Row>(sql`SELECT * FROM voice_handoffs WHERE day >= ${from} ORDER BY day DESC, area`)
    .map(toHandoff);
}
