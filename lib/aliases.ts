import { sql } from "drizzle-orm";
import { getDb } from "./db";

/**
 * AIセッションの呼び名(例: claude-code:haruki →「事業AI」)。
 * セッション名と頼む相手が頭の中で結びつかないため、画面・通知ではこの名前で出す。
 * 人間が付け替えたものはデータベース(meta)に持ち、既定より優先する
 */
export const DEFAULT_AI_ALIASES: Record<string, string> = {
  "claude-code:haruki": "事業AI",
  "claude-code:app-dev": "開発AI",
  "claude-code:private": "プライベートAI",
};

export const AI_ALIAS_MAX = 20;
const KEY = "ai_aliases";

function stored(): Record<string, string> {
  const row = getDb().get<{ value: string } | undefined>(sql`SELECT value FROM meta WHERE key = ${KEY}`);
  try {
    const v = row ? JSON.parse(row.value) : {};
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

/** セッション名 → 呼び名。既定に、人間の付け替えを重ねる(空文字は「呼び名なし」) */
export function getAiAliases(): Record<string, string> {
  const merged = { ...DEFAULT_AI_ALIASES, ...stored() };
  return Object.fromEntries(Object.entries(merged).filter(([, v]) => v.trim() !== ""));
}

/**
 * 作業用の子のセッション(#814 の C。「親の名前-札」と名乗る)なら、受付の親の名前を返す。子でなければ自分のまま。
 * 親と認めるのは、呼び名の表にある名前だけ(人間が呼び名を外した物も含む)。表にある名前は、それ自体が1つの AI。
 * 名前に - を含む AI(例 claude-code:app-dev)を、頭の名前の AI の子と取り違えないため。
 * 孫(親-札-札)も、表にある一番長い名前へ戻す(#1018)
 */
export function aiFamilyRoot(actor: string): string {
  if (!actor.startsWith("ai:")) return actor;
  const id = actor.slice(3);
  const known = Object.keys({ ...DEFAULT_AI_ALIASES, ...stored() });
  const root = known.filter((k) => id === k || (id.startsWith(`${k}-`) && id.length > k.length + 1)).sort((a, b) => b.length - a.length)[0];
  return root ? `ai:${root}` : actor;
}

/** 呼び名を付け替える。空文字で呼び名を外す(既定があっても出さない) */
export function setAiAlias(id: string, alias: string): Record<string, string> {
  const name = alias.trim();
  if (!id.trim()) throw new Error("セッション名がありません");
  if (name.length > AI_ALIAS_MAX) throw new Error(`呼び名は${AI_ALIAS_MAX}文字までです`);
  const next = { ...stored(), [id.trim()]: name };
  getDb().run(sql`INSERT OR REPLACE INTO meta (key, value) VALUES (${KEY}, ${JSON.stringify(next)})`);
  return getAiAliases();
}

export { aiDisplayName } from "./aiName";
