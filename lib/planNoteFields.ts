/**
 * 計画のメモ(#736)の欄の名前と上限。画面(ブラウザ)からも読むので、データベースを読まない物だけを置く。
 * 書き込みは lib/planNotes.ts
 */
export const NOTE_FIELDS = ["name", "purpose", "finish", "why"] as const;
export type NoteField = (typeof NOTE_FIELDS)[number];
export const NOTE_LABELS: Record<NoteField, string> = { name: "名前", purpose: "目的", finish: "終わりの形", why: "切り方の考え" };
/** 1行の長さの上限。長い文は計画のタスクの説明に書く */
export const NOTE_MAX = 200;
/**
 * 計画の名前の上限(#1501)。名前は、計画カードとテーマのページで、タスクから見つけた名前(【目利き】など)の代わりに出す。
 * 段の題名の頭の【名前】は長くすると全部の段の題名が長くなるので、名前だけを別に持つ(人間が A を選んだ。質問673)。
 * 目安は全角16字。スマホで1行に収まらない長さは断る
 */
export const NAME_MAX = 30;
/** 欄ごとの上限 */
export const noteMax = (f: NoteField) => (f === "name" ? NAME_MAX : NOTE_MAX);

/**
 * 画面に出す計画の名前(#1501)。名前の欄があればそれ。無ければ、タスクから見つけた名前(【名前】の計画は【】で囲む)。
 * bracket: false の時は【】で囲まない(ホームの計画カードは前から囲まずに出していた)
 */
export function planDisplayName(plan: { kind: string; title: string }, note: { name?: string | null } | null | undefined, bracket = true): string {
  const name = note?.name?.trim();
  if (name) return name;
  return bracket && plan.kind === "label" ? `【${plan.title}】` : plan.title;
}
