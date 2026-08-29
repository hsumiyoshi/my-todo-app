/**
 * クイック入力の簡易記法パーサ(DESIGN.md §5)。
 * 対応: `#タグ` / `due:today|tomorrow|YYYY-MM-DD` / `sched:同形式` / `proj:プロジェクト名`
 *       / `status:todo などステータス直接指定`
 */
export interface QuickParsed {
  title: string;
  tags: string[];
  dueDate?: string;
  scheduledDate?: string;
  project?: string;
  status?: string;
  /** `@ai` でAI委任 */
  assigneeType?: string;
  /** `p0`〜`p3` */
  priority?: number;
  /** ` ac:` 以降は受け入れ条件(行末まで) */
  acceptance?: string;
}

const QUICK_STATUSES = [
  "inbox",
  "backlog",
  "todo",
  "doing",
  "waiting",
  "waiting_ext",
  "done",
];

function resolveDate(token: string, today: string): string | undefined {
  if (token === "today") return today;
  if (token === "tomorrow") {
    const d = new Date(`${today}T00:00:00`);
    d.setDate(d.getDate() + 1);
    return d.toISOString().slice(0, 10);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(token)) return token;
  return undefined;
}

export function parseQuickInput(input: string, today: string): QuickParsed {
  const tags: string[] = [];
  let dueDate: string | undefined;
  let scheduledDate: string | undefined;
  let project: string | undefined;
  let status: string | undefined;
  let assigneeType: string | undefined;
  let priority: number | undefined;
  let acceptance: string | undefined;

  // ` ac:` 以降はスペースを含む受け入れ条件として丸ごと取り出す
  const acSplit = input.split(/\sac:/);
  if (acSplit.length > 1) {
    acceptance = acSplit.slice(1).join(" ac:").trim();
    input = acSplit[0];
  }

  const rest = input
    .split(/\s+/)
    .filter((word) => {
      if (word.startsWith("#") && word.length > 1) {
        tags.push(word.slice(1));
        return false;
      }
      const proj = word.match(/^proj:(\S+)$/);
      if (proj) {
        project = proj[1];
        return false;
      }
      const due = word.match(/^due:(\S+)$/);
      if (due) {
        const resolved = resolveDate(due[1], today);
        if (resolved) {
          dueDate = resolved;
          return false;
        }
      }
      const sched = word.match(/^sched:(\S+)$/);
      if (sched) {
        const resolved = resolveDate(sched[1], today);
        if (resolved) {
          scheduledDate = resolved;
          return false;
        }
      }
      const st = word.match(/^status:(\S+)$/);
      if (st && QUICK_STATUSES.includes(st[1])) {
        status = st[1];
        return false;
      }
      if (word === "@ai") {
        assigneeType = "ai";
        return false;
      }
      const prio = word.match(/^[pP]([0-3])$/);
      if (prio) {
        priority = Number(prio[1]);
        return false;
      }
      return true;
    })
    .join(" ")
    .trim();

  return {
    title: rest,
    tags,
    dueDate,
    scheduledDate,
    project,
    status,
    assigneeType,
    priority,
    acceptance,
  };
}
