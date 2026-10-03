/**
 * クイック入力の簡易記法パーサ(DESIGN.md §5)。
 * 対応: `#タグ` / `due:today|tomorrow|YYYY-MM-DD` / `sched:同形式` / `proj:プロジェクト名`
 *       / `status:todo などステータス直接指定` / `every:week` などの繰り返し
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
  /** `every:week` などの繰り返し */
  recur?: string;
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
    // toISOString()はUTC変換で日付が巻き戻る(JSTでtomorrowが今日になる)ため、ローカルで組み立てる
    const d = new Date(`${today}T00:00:00`);
    d.setDate(d.getDate() + 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
      d.getDate()
    ).padStart(2, "0")}`;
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
  let recur: string | undefined;

  /** トークンなら解釈して消費する。トークンでなければfalse */
  const tryConsume = (word: string): boolean => {
    if (word.startsWith("#") && word.length > 1) {
      tags.push(word.slice(1));
      return true;
    }
    const proj = word.match(/^proj:(\S+)$/);
    if (proj) {
      project = proj[1];
      return true;
    }
    const due = word.match(/^due:(\S+)$/);
    if (due) {
      const resolved = resolveDate(due[1], today);
      if (resolved) {
        dueDate = resolved;
        return true;
      }
    }
    const sched = word.match(/^sched:(\S+)$/);
    if (sched) {
      const resolved = resolveDate(sched[1], today);
      if (resolved) {
        scheduledDate = resolved;
        return true;
      }
    }
    const st = word.match(/^status:(\S+)$/);
    if (st && QUICK_STATUSES.includes(st[1])) {
      status = st[1];
      return true;
    }
    const every = word.match(/^every:(day|weekday|week|month|[1-9]\d{0,2}[dwm])$/);
    if (every) {
      recur = every[1];
      return true;
    }
    if (word === "@ai") {
      assigneeType = "ai";
      return true;
    }
    const prio = word.match(/^[pP]([0-3])$/);
    if (prio) {
      priority = Number(prio[1]);
      return true;
    }
    return false;
  };

  // ` ac:` 以降はスペースを含む受け入れ条件として丸ごと取り出す(全角コロンも許容)
  const acSplit = input.split(/\s+ac[::]/);
  if (acSplit.length > 1) {
    let acText = acSplit.slice(1).join(" ac:").trim();
    input = acSplit[0];
    // 受け入れ条件の末尾に続くトークン(`X ac:条件 @ai p1` など)は救出して解釈する
    const acWords = acText.split(/\s+/);
    while (acWords.length > 1 && tryConsume(acWords[acWords.length - 1])) {
      acWords.pop();
    }
    acText = acWords.join(" ");
    acceptance = acText || undefined;
  }

  const rest = input
    .split(/\s+/)
    .filter((word) => !tryConsume(word))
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
    recur,
  };
}
