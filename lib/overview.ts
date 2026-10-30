import { planLabel } from "./planLabel";

/**
 * 今日の始めの「全体を見渡す」(#380)。登録済みの未完了を、計画・プロジェクトごとにまとめる。
 * 届いた物に応えるのでなく、自分の持ち物の全体を見てから今日を決めるため、AI担当の物は数だけにする
 */

export interface OverviewTask {
  id: string;
  seq: number | null;
  title: string;
  status: string;
  project: string | null;
  parentId: string | null;
  assigneeType: string;
  dueDate: string | null;
}

export interface OverviewGroup<T extends OverviewTask> {
  key: string;
  /** plan: 親タスクか題名の【名前】でまとめた計画。project: プロジェクト。none: どちらも無い物 */
  kind: "plan" | "project" | "none";
  title: string;
  tasks: T[];
}

/** 見渡す物の状態(済み・Archive・判断待ちは入れない。判断待ちはAIの質問なので、AIの画面で見る) */
export const OVERVIEW_STATUSES = ["doing", "todo", "backlog", "inbox"] as const;
const rank = (s: string) => {
  const i = (OVERVIEW_STATUSES as readonly string[]).indexOf(s);
  return i < 0 ? OVERVIEW_STATUSES.length : i;
};
const KIND_ORDER = { plan: 0, project: 1, none: 2 } as const;

/** 作業中 → Todo → Backlog → Inbox、同じ置き場は締切の近い順(締切の無い物は後)、最後に番号順 */
const byStatus = (a: OverviewTask, b: OverviewTask) =>
  rank(a.status) - rank(b.status) ||
  (a.dueDate ?? "9999-99-99").localeCompare(b.dueDate ?? "9999-99-99") ||
  (a.seq ?? 0) - (b.seq ?? 0);

export function overviewGroups<T extends OverviewTask>(all: T[]): { groups: OverviewGroup<T>[]; aiCount: number } {
  const open = all.filter((t) => (OVERVIEW_STATUSES as readonly string[]).includes(t.status));
  const mine = open.filter((t) => t.assigneeType !== "ai");
  const byId = new Map(mine.map((t) => [t.id, t]));
  // 子を持つ親は、計画の見出しにする(親そのものは項目に並べない)
  const parents = new Set(mine.filter((t) => t.parentId && byId.has(t.parentId)).map((t) => t.parentId!));
  const groups = new Map<string, OverviewGroup<T>>();
  const put = (key: string, kind: OverviewGroup<T>["kind"], title: string, t: T) => {
    const g = groups.get(key) ?? { key, kind, title, tasks: [] };
    g.tasks.push(t);
    groups.set(key, g);
  };
  for (const t of mine) {
    if (parents.has(t.id)) continue;
    const parent = t.parentId ? byId.get(t.parentId) : undefined;
    const label = planLabel(t.title);
    if (parent) put(`parent:${parent.id}`, "plan", parent.title, t);
    else if (label) put(`label:${label}`, "plan", `【${label}】`, t);
    else if (t.project) put(`project:${t.project}`, "project", t.project, t);
    else put("none", "none", "どこにも入っていない物", t);
  }
  // 入れ子(子もまた親)で項目が残らなかった親は、親そのものを項目にして残す(見渡す物から消さない)
  for (const id of parents) if (!groups.has(`parent:${id}`)) put(`parent:${id}`, "plan", byId.get(id)!.title, byId.get(id)!);
  const list = [...groups.values()];
  for (const g of list) g.tasks.sort(byStatus);
  // 計画 → プロジェクト → どこにも入っていない物。同じ種類は件数の多い順、同じ数なら名前順
  list.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || b.tasks.length - a.tasks.length || a.title.localeCompare(b.title, "ja"));
  return { groups: list, aiCount: open.length - mine.length };
}

/** 仕分けた1件を入れる先(#390)。計画(親タスク)なら子に、【名前】の計画なら題名の頭に名前を、プロジェクトならそのプロジェクトに */
export interface Destination {
  title: string;
  parentId?: string;
  project?: string;
  titlePrefix?: string;
}

/** まとまりを入れ先にする。どこにも入っていない物のまとまりは、入れ先にならない */
export function destinationOf(g: Pick<OverviewGroup<OverviewTask>, "key" | "title">): Destination | null {
  const [kind, ...rest] = g.key.split(":");
  const value = rest.join(":");
  if (kind === "parent") return { title: g.title, parentId: value };
  if (kind === "label") return { title: g.title, titlePrefix: `【${value}】` };
  if (kind === "project") return { title: g.title, project: value };
  return null;
}

/** 入れ先に合わせて題名を直す(【名前】の計画は、頭に名前が無ければ付ける) */
export function titleFor(title: string, dest: Destination | null): string {
  const t = title.trim();
  if (!dest?.titlePrefix || t.startsWith(dest.titlePrefix)) return t;
  return `${dest.titlePrefix}${t}`;
}
