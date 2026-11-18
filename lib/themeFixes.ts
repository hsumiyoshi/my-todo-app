import { sql } from "drizzle-orm";
import { getDb } from "./db";
import type { ThemeFixMap } from "./frameRules";

/**
 * 人間がテーマのページで手で直した紐づけ(#752)。人間は「テーマ・計画・タスクの紐づけはAIが自動でやるのはいいけど、
 * 修正が効くようにしてほしい」と書いた。設定(frames.settings)とは別の meta に持つ。
 * 設定の画面は設定を丸ごと保存し直すので、同じ所に置くと、画面を知らない古い形の保存で消えるため。
 * - tasks・labels: 手で直したテーマ。ルールより先に効く(lib/frameRules.ts の categoryOf)
 * - plans: 計画に入れた・外した記録。戻すための前の形と、AIに上書きさせないための印(lib/tasks.ts)
 * ここは台帳の読み書きだけを置く(lib/frames.ts から読むので、タスクや設定のモジュールは読み込まない)
 */

export interface PlanPin {
  taskId: string;
  /** 最後にした事。計画に入れた(join)か、外した(leave)か */
  action: "join" | "leave";
  /** 画面に出す計画の名前(【名前】か、親の題名) */
  plan: string;
  /** 直す前の形(戻す時に使う)。2回直しても、最初の形を残す */
  before: { title: string; parentId: string | null };
  /** 直した後の形(戻す時に、その後に変わっていないかを見る) */
  after: { title: string; parentId: string | null };
  /** 外した時に、テーマが変わらないよう足した直し(戻す時に一緒に消す) */
  addedTheme: boolean;
  at: string;
}

export interface ThemeFixes extends ThemeFixMap {
  plans: PlanPin[];
}

const META_KEY = "themes.fixes";
export const EMPTY_FIXES: ThemeFixes = { tasks: {}, labels: {}, plans: [] };

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const strMap = (v: unknown): Record<string, string> =>
  isRecord(v) ? Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === "string" && !!e[1])) : {};

/** 手で直した紐づけを読む。壊れた記録は、無い物として扱う */
export function readThemeFixes(): ThemeFixes {
  const raw = getDb().get<{ value: string } | undefined>(sql`SELECT value FROM meta WHERE key = ${META_KEY}`)?.value;
  if (!raw) return { tasks: {}, labels: {}, plans: [] };
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    const plans = (Array.isArray(v.plans) ? v.plans : []).filter(
      (p): p is PlanPin => isRecord(p) && typeof p.taskId === "string" && isRecord(p.before) && isRecord(p.after)
    );
    return { tasks: strMap(v.tasks), labels: strMap(v.labels), plans };
  } catch {
    return { tasks: {}, labels: {}, plans: [] };
  }
}

export function writeThemeFixes(f: ThemeFixes): void {
  getDb().run(sql`INSERT INTO meta (key, value) VALUES (${META_KEY}, ${JSON.stringify(f)}) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
}

/** そのタスクを、人間が計画に入れた・外したか(AIの書き換えを断るのに使う) */
export function planPinOf(taskId: string): PlanPin | undefined {
  return readThemeFixes().plans.find((p) => p.taskId === taskId);
}
