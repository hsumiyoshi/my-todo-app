/**
 * クイック入力の簡易記法パーサ(DESIGN.md §5)。
 * 対応: `#タグ` / `due:today|tomorrow|YYYY-MM-DD` / `sched:同形式` / `every:week` などの繰り返し
 *       / `@ai` / `p0`〜`p3` / ` ac:` 以降は受け入れ条件。
 * (`proj:` と `status:` は廃止。置き場は追加UIの選択か、@ai・日付で決める)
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
  // proj: / status: は廃止(返り値の形は互換のため残す)
  const project: string | undefined = undefined;
  const status: string | undefined = undefined;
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
    // 台帳の RECUR_PATTERN と同じ範囲(2桁まで)。3桁は解釈しても起票で 400 になっていた
    const every = word.match(/^every:(day|weekday|week|month|[1-9]\d?[dwm])$/);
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
    // 受け入れ条件の末尾に続くトークン(`X ac:条件 @ai p1` など)は救出して解釈する。
    // 条件の中の改行は残す(貼り付けた箇条書きを1行に潰さない)
    let m: RegExpMatchArray | null;
    while ((m = acText.match(/^([\s\S]*\S)\s+(\S+)$/)) && tryConsume(m[2])) {
      acText = m[1];
    }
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
