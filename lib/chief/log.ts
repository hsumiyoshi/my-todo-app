/**
 * 秘書長がした事(#1348)の一覧。クローンの画面に出す。どれにも印を付け、人間は「違う」を押せる。
 * - つついた(chief_nudges): 「違う」で、その詰まりをもうつつかない
 * - 提案した(秘書長がアプリから出した判断の札): 「違う」は受付の窓の札で押す
 * - 振り分け・順番の札(chat_proposals の route・order): 秘書長が任されて当てた物は「違う」で戻し、任せるのをやめる
 */
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { getTask } from "../tasks";
import { assigneeLabel, judgmentState, orderState, priorityText, routeState } from "../chat/store";
import { recentNudges } from "./nudge";

export type ChiefLogKind = "nudge" | "propose" | "route" | "order";

export interface ChiefLogItem {
  key: string;
  kind: ChiefLogKind;
  /** つつきの番号か、札の番号 */
  id: number;
  at: string;
  task: { id: string; seq: number | null; title: string } | null;
  /** 何をしたかの1行 */
  text: string;
  /** 今どうなっているか(「AI にコメントした」「まだ答えていない」「秘書長が当てた」など) */
  state: string;
  /** この画面で「違う」を押せる(つつきと、秘書長が当てた札) */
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
  direct: "任されて、秘書長が当てた",
  wrong: "秘書長が当てた後、人間が「違う」と言って戻した",
};

/** 札の今の様子。「違う」で戻さなかった時と、古くなって当てなかった時は、その訳も出す */
function cardState(st: { outcome?: string | null; revertNote?: string | null; stale?: string | null }): string {
  if (st.outcome === "wrong" && st.revertNote) return `秘書長が当てた後、人間が「違う」と言った。元には戻していない(${st.revertNote})`;
  if (st.outcome) return OUTCOME_LABEL[st.outcome] ?? st.outcome;
  if (st.stale) return `当てていない: ${st.stale}(札を出した後にタスクが変わった)`;
  return "まだ答えていない(受付の窓の札)";
}

type CardRow = { id: number; kind: string; title: string; description: string | null; target_task_id: string | null; changes: string | null; created_at: string; applied_at: string | null };

/** 新しい順に limit 件。つつきと、秘書長の札(振り分け・順番・アプリから出した判断) */
export function chiefLog(limit = 20): ChiefLogItem[] {
  const items: ChiefLogItem[] = recentNudges(limit).map((n) => ({
    key: `nudge:${n.id}`,
    kind: "nudge",
    id: n.id,
    at: n.at,
    task: ref(n.taskId),
    text: `つついた: ${n.line}`,
    state: n.wrongAt ? "「違う」と言われた(もうつつかない)" : n.owner === "ai" ? "AI にコメントした" : "画面に1行を出した(通知は送らない)",
    canWrong: !n.wrongAt,
  }));
  const cards = getDb().all<CardRow>(
    sql`SELECT id, kind, title, description, target_task_id, changes, created_at, applied_at FROM chat_proposals
      WHERE kind IN ('route', 'order') OR (kind = 'judgment' AND json_valid(changes) AND json_extract(changes, '$.source') = 'chief')
      ORDER BY id DESC LIMIT ${limit}`
  );
  for (const c of cards) {
    if (c.kind === "judgment") {
      const st = judgmentState(c.changes);
      items.push({
        key: `card:${c.id}`,
        kind: "propose",
        id: c.id,
        at: c.created_at,
        task: ref(c.target_task_id),
        text: `提案した: ${c.description ?? ""}`,
        state: st.verdict === "agreed" ? "人間が「そのとおり」と答えた" : st.verdict === "differed" ? "人間が「違う」と答えた" : "まだ答えていない(受付の窓の札)",
        canWrong: false,
      });
      continue;
    }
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

/** 秘書長の札の数(提案・振り分け・順番) */
export function chiefCardCounts(): { propose: number; route: number; order: number } {
  const r = getDb().get<{ propose: number | null; route: number | null; order: number | null }>(
    sql`SELECT SUM(kind = 'judgment' AND json_valid(changes) AND json_extract(changes, '$.source') = 'chief') AS propose,
      SUM(kind = 'route') AS route, SUM(kind = 'order') AS "order" FROM chat_proposals`
  );
  return { propose: r?.propose ?? 0, route: r?.route ?? 0, order: r?.order ?? 0 };
}
