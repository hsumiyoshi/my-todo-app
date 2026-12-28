/**
 * 秘書がした事(#1348)の一覧。秘書の画面に出す。
 * - 朝の報告(#1754)で聞いた物と、人間の答え。答えるのは、ホームの朝の報告
 * - 振り分け・順番の札(chat_proposals の route・order): 秘書長が任されて当てた物は「違う」で戻し、任せるのをやめる
 */
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { getTask } from "../tasks";
import { assigneeLabel, orderState, priorityText, routeState } from "../chat/store";
import { getAiAliases } from "../aliases";
import { isStallPlan, stallPlanLine } from "./stallRules";

export type ChiefLogKind = "stall" | "route" | "order";

export interface ChiefLogItem {
  key: string;
  kind: ChiefLogKind;
  /** 報告の1件の番号か、札の番号 */
  id: number;
  at: string;
  task: { id: string; seq: number | null; title: string } | null;
  /** 何をしたかの1行 */
  text: string;
  /** 今どうなっているか(「まだ答えていない」「秘書が当てた」など) */
  state: string;
  /** この画面で「違う」を押せる(秘書が当てた札) */
  canWrong: boolean;
}

const ref = (id: string | null) => {
  const t = id ? getTask(id) : null;
  return t ? { id: t.id, seq: t.seq, title: t.title } : null;
};

const OUTCOME_LABEL: Record<string, string> = {
  used: "人間がそのまま当てた",
  edited: "人間が変えて当てた",
  differed: "人間が「違う」と答えた",
  direct: "任されて、秘書が当てた",
  wrong: "秘書が当てた後、人間が「違う」と言って戻した",
};

/** 札の今の様子。「違う」で戻さなかった時と、古くなって当てなかった時は、その訳も出す */
function cardState(st: { outcome?: string | null; revertNote?: string | null; stale?: string | null }): string {
  if (st.outcome === "wrong" && st.revertNote) return `秘書が当てた後、人間が「違う」と言った。元には戻していない(${st.revertNote})`;
  if (st.outcome) return OUTCOME_LABEL[st.outcome] ?? st.outcome;
  if (st.stale) return `当てていない: ${st.stale}(札を出した後にタスクが変わった)`;
  return "まだ答えていない(窓の札)";
}

type CardRow = { id: number; kind: string; title: string; description: string | null; target_task_id: string | null; changes: string | null; created_at: string; applied_at: string | null };

type StallRow = { id: number; task_id: string; facts: string; why: string | null; plan: string | null; ai_part: string | null; ai_id: string | null; outcome: string | null; reply: string | null; done: string | null; created_at: string };

/** 朝の報告の1件に、人間がどう答えたか */
function stallState(r: StallRow): string {
  if (r.outcome === "used") return `案のボタンを押した: ${r.done ?? ""}`;
  if (r.outcome === "replied") return `返事を書いた: ${r.reply ?? ""}`;
  if (r.outcome === "wrong") return "「もう聞かない」を押した";
  return "まだ答えていない";
}

/** 新しい順に limit 件。朝の報告で聞いた物と、秘書の札(振り分け・順番) */
export function chiefLog(limit = 20): ChiefLogItem[] {
  const db = getDb();
  const asked = db.all<StallRow>(sql`SELECT i.id, i.task_id, i.facts, i.why, i.plan, i.ai_part, i.ai_id, i.outcome, i.reply, i.done, r.created_at FROM stall_items i JOIN stall_reports r ON r.id = i.report_id ORDER BY i.id DESC LIMIT ${limit}`);
  const items: ChiefLogItem[] = asked.map((r) => ({
    key: `stall:${r.id}`,
    kind: "stall",
    id: r.id,
    at: r.created_at,
    task: ref(r.task_id),
    text: isStallPlan(r.plan) ? `案: ${stallPlanLine({ plan: r.plan, into: null, aiPart: r.ai_part, aiName: r.ai_id ? (getAiAliases()[r.ai_id] ?? null) : null, waits: null })}。訳: ${r.why ?? r.facts}` : r.facts,
    state: stallState(r),
    canWrong: false,
  }));
  const cards = db.all<CardRow>(
    sql`SELECT id, kind, title, description, target_task_id, changes, created_at, applied_at FROM chat_proposals WHERE kind IN ('route', 'order') ORDER BY id DESC LIMIT ${limit}`
  );
  for (const c of cards) {
    if (c.kind === "route") {
      const st = routeState(c.changes);
      items.push({
        key: `card:${c.id}`,
        kind: "route",
        id: c.id,
        at: c.created_at,
        task: ref(c.target_task_id),
        text: `振り分け: #${st.seq} → ${assigneeLabel(st.applied?.to ?? st.to)}`,
        state: cardState(st),
        canWrong: st.outcome === "direct",
      });
      continue;
    }
    const st = orderState(c.changes);
    items.push({
      key: `card:${c.id}`,
      kind: "order",
      id: c.id,
      at: c.created_at,
      task: null,
      text: `順番: ${st.items.map((i) => `#${i.seq} ${priorityText(i.from)}→${priorityText(i.to)}`).join("・")}`,
      state: cardState(st),
      canWrong: st.outcome === "direct",
    });
  }
  return items.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).slice(0, limit);
}

/** これまでの数(朝の報告で聞いた物・振り分け・順番) */
export function chiefCounts(): { stall: number; route: number; order: number } {
  const db = getDb();
  const r = db.get<{ route: number | null; order: number | null }>(sql`SELECT SUM(kind = 'route') AS route, SUM(kind = 'order') AS "order" FROM chat_proposals`);
  return { stall: db.get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM stall_items`)!.n, route: r?.route ?? 0, order: r?.order ?? 0 };
}
