/**
 * 声の聞き取り(#1825)で、先に渡す言葉。聞き間違えやすい名前(計画・タスク・AI・言葉の表)を渡すと、その字で書かれやすい。
 *
 * OpenAI に送るので、要る物だけにする。
 * - タスクは、題名の全文でなく、名前らしい言葉だけを抜く
 * - 私生活(project = private と、プライベートAIの担当)のタスクと、「もの・こと・人」の名前は使わない
 * - パスワードか番号らしき物のある題名は使わない
 */
import { sql } from "drizzle-orm";
import { getAiAliases } from "../aliases";
import { secretaryName } from "../chat/settings";
import { hasSecret } from "../clone/chiefRules";
import { getDb } from "../db";
import { listTerms } from "../glossary/store";
import { planLabel, withoutPlanLabel } from "../planLabel";

export const HINT_MAX = 120;
const WORD_MAX = 30;
/** 題名を読むタスクの数。最後に動いた順(今話しそうな物から) */
const TASKS = 80;

/** 名前らしい言葉: 英字で始まる語・3字からの片仮名・2字からの漢字 */
const NAME_LIKE = /[A-Za-z][A-Za-z0-9.+-]*[A-Za-z0-9+]|[ァ-ヶー]{3,}|[一-龠々]{2,}/g;
export const wordsOf = (title: string): string[] => title.normalize("NFKC").match(NAME_LIKE) ?? [];

/** 口が断る字(< > と改行)のある物・長い物を外し、重なりを除いて、上限までにする */
export function cleanHints(words: string[]): string[] {
  const seen = new Set<string>();
  for (const raw of words) {
    const w = raw.trim();
    if (w.length < 2 || w.length > WORD_MAX || /[<>\r\n]/.test(w) || hasSecret(w)) continue;
    seen.add(w);
    if (seen.size >= HINT_MAX) break;
  }
  return [...seen];
}

export function speechHints(): string[] {
  const titles = getDb()
    .all<{ title: string }>(
      sql`SELECT title FROM tasks WHERE status NOT IN ('done', 'archived') AND coalesce(project, '') != 'private' AND coalesce(assignee_id, '') NOT LIKE 'claude-code:private%'
          ORDER BY coalesce(moved_at, created_at) DESC LIMIT ${TASKS}`
    )
    .map((t) => t.title)
    .filter((t) => !hasSecret(t));
  const plans = titles.flatMap((t) => planLabel(t) ?? []);
  const rest = titles.flatMap((t) => wordsOf(withoutPlanLabel(t, planLabel(t) ?? "")));
  const terms = listTerms({ status: "approved" }).map((t) => t.term);
  return cleanHints([secretaryName(), ...Object.values(getAiAliases()), ...plans, ...terms, ...rest]);
}
