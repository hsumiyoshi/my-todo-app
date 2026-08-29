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
      return true;
    })
    .join(" ")
    .trim();

  return { title: rest, tags, dueDate, scheduledDate, project, status };
}
