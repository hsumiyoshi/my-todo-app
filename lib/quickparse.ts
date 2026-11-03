/**
 * クイック入力の簡易記法パーサ(DESIGN.md §5)。
 * 対応: `#タグ` / `due:today|tomorrow|YYYY-MM-DD` / `sched:同形式` / `every:week` などの繰り返し
 *       / `@ai` / `@事業` などAIの呼び名(名指し) / `p0`〜`p3` / ` ac:` 以降は受け入れ条件。
 * (`proj:` と `status:` は廃止。置き場は追加UIの選択か、@ai・日付で決める)
 * 時刻: `15:00` / `明日15:00` / `10/9 15:00` / `15:00-16:30` で時間枠に置く。時刻と一緒の `30分`・`1.5h` は長さ(見積り)
 */
import { RECUR_PATTERN } from "./recur";

export interface QuickParsed {
  title: string;
  tags: string[];
  dueDate?: string;
  scheduledDate?: string;
  project?: string;
  status?: string;
  /** `@ai` でAI委任 */
  assigneeType?: string;
  /** `@事業` などAIの呼び名で書いた時の名指し(セッション名) */
  assigneeId?: string;
  /** `p0`〜`p3` */
  priority?: number;
  /** ` ac:` 以降は受け入れ条件(行末まで) */
  acceptance?: string;
  /** `every:week` などの繰り返し */
  recur?: string;
  /** `15:00` などの時刻から作る時間枠(YYYY-MM-DDTHH:MM:SS) */
  timeBlockStart?: string;
  timeBlockEnd?: string;
  /** 時刻と一緒に書いた長さ(`30分`・`1.5h`)か、範囲(`15:00-16:30`)の分数 */
  estimateMin?: number;
}

/** 時刻の長さを書かない時の時間枠(タイムラインの既定と同じ1時間) */
const DEFAULT_BLOCK_MIN = 60;
const DAY_WORD = "今日|明日|明後日|today|tomorrow|\\d{1,2}/\\d{1,2}";
const TIME = "([01]?\\d|2[0-3])[::]([0-5]\\d)";
/** 日の言葉と時刻を空白で分けて書いた時に、内部でつなぐ印(「1/5 10:00」を「1/510:00」と読み違えない) */
const SEP = "\u0001";
const RANGE = `(?:[-~〜–](24[::]00|${TIME}))?`;
const TIME_TOKEN = new RegExp(`^(?:(${DAY_WORD})${SEP}?)?${TIME}${RANGE}$`);
const DAY_ONLY = new RegExp(`^(?:${DAY_WORD})$`);
const TIME_ONLY = new RegExp(`^${TIME}${RANGE}$`);
const DURATION_TOKEN = /^(?:(\d{1,4})(?:分|m|min)|(\d{1,2}(?:\.\d+)?)(?:h|時間))$/;

function addDaysLocal(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00`);
  d.setDate(d.getDate() + days);
  return d.toLocaleDateString("sv-SE");
}

/** 時刻に付けた日の言葉を日付にする。M/D は今日より前なら来年の物とみなす。実在しない日は undefined */
function resolveDayWord(word: string, today: string): string | undefined {
  if (word === "今日" || word === "today") return today;
  if (word === "明日" || word === "tomorrow") return addDaysLocal(today, 1);
  if (word === "明後日") return addDaysLocal(today, 2);
  const [m, d] = word.split("/").map(Number);
  let year = Number(today.slice(0, 4));
  const fmt = (y: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  if (fmt(year) < today) year += 1;
  const date = fmt(year);
  return new Date(`${date}T00:00:00`).toLocaleDateString("sv-SE") === date ? date : undefined;
}

const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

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

/**
 * `@事業` `@事業AI` `@haruki` のような書き方を、呼び名からAIのセッション名にする。
 * 呼び名・呼び名から末尾の「AI」を除いた物・セッション名の後ろ半分の、どれかと一致すれば名指し
 */
export function aiMention(word: string, aliases: Record<string, string>): string | undefined {
  const norm = (v: string) => v.normalize("NFKC").trim().toLowerCase();
  // 全角の ＠ と、文末の句読点(「@事業、」「@開発AI。」)も受け付ける
  const w = norm(word).replace(/[、。,.!?]+$/, "");
  if (!w.startsWith("@") || w.length < 2) return undefined;
  const name = w.slice(1);
  for (const [id, alias] of Object.entries(aliases)) {
    const names = [alias, alias.replace(/\s*ai$/i, ""), id.replace(/^[\w-]+:/, "")].map(norm).filter(Boolean);
    if (names.includes(name)) return id;
  }
  return undefined;
}

/** aiAliases を渡すと、`@呼び名` で担当のAIを名指しできる(セッション名 → 呼び名) */
export function parseQuickInput(input: string, today: string, aiAliases: Record<string, string> = {}): QuickParsed {
  const tags: string[] = [];
  let dueDate: string | undefined;
  let scheduledDate: string | undefined;
  // proj: / status: は廃止(返り値の形は互換のため残す)
  const project: string | undefined = undefined;
  const status: string | undefined = undefined;
  let assigneeType: string | undefined;
  let assigneeId: string | undefined;
  let priority: number | undefined;
  let acceptance: string | undefined;
  let recur: string | undefined;
  let time: { day?: string; start: number; end?: number } | undefined;
  let duration: number | undefined;

  /** トークンなら解釈して消費する。トークンでなければfalse */
  const tryConsume = (word: string): boolean => {
    const t = !time ? word.match(TIME_TOKEN) : null;
    if (t) {
      const day = t[1] ? resolveDayWord(t[1], today) : undefined;
      if (!t[1] || day) {
        const start = Number(t[2]) * 60 + Number(t[3]);
        const end = t[4] ? (t[5] ? Number(t[5]) * 60 + Number(t[6]) : 24 * 60) : undefined;
        time = { day, start, end: end !== undefined && end > start ? end : undefined };
        return true;
      }
    }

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
    // 曜日指定 every:dow:135・第N◯曜日 every:nth:22 も受ける(#473)
    const every = word.match(/^every:(.+)$/);
    if (every && RECUR_PATTERN.test(every[1])) {
      recur = every[1];
      return true;
    }
    if (word === "@ai") {
      assigneeType = "ai";
      return true;
    }
    const named = aiMention(word, aiAliases);
    if (named) {
      assigneeType = "ai";
      assigneeId = named;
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

  // 「明日 15:00」のように日と時刻の間に空白があっても、1つの時刻として読む
  const kept: string[] = [];
  const words = input.split(/\s+/);
  for (let i = 0; i < words.length; i++) {
    const pair = !time && DAY_ONLY.test(words[i]) && TIME_ONLY.test(words[i + 1] ?? "");
    if (pair && tryConsume(`${words[i]}${SEP}${words[i + 1]}`)) {
      i++;
      continue;
    }
    if (!tryConsume(words[i])) kept.push(words[i]);
  }
  // 長さ(30分など)は時刻と一緒の時だけ読む。時刻が無ければ題名の一部のまま残す
  const consumeDuration = (word: string): boolean => {
    const dur = duration === undefined ? word.match(DURATION_TOKEN) : null;
    const min = dur ? (dur[1] ? Number(dur[1]) : Math.round(Number(dur[2]) * 60)) : 0;
    if (min <= 0 || min > 24 * 60) return false;
    duration = min;
    return true;
  };
  const rest = (time ? kept.filter((word) => !consumeDuration(word)) : kept).join(" ").trim();

  let timeBlockStart: string | undefined;
  let timeBlockEnd: string | undefined;
  let estimateMin: number | undefined;
  if (time) {
    const day = time.day ?? scheduledDate ?? today;
    scheduledDate ??= day;
    estimateMin = time.end !== undefined ? time.end - time.start : duration;
    const end = Math.min(time.start + (estimateMin ?? DEFAULT_BLOCK_MIN), 24 * 60);
    timeBlockStart = `${day}T${hhmm(time.start)}:00`;
    timeBlockEnd = `${day}T${hhmm(end)}:00`;
  }

  return {
    title: rest,
    tags,
    dueDate,
    scheduledDate,
    project,
    status,
    assigneeType,
    assigneeId,
    priority,
    acceptance,
    recur,
    timeBlockStart,
    timeBlockEnd,
    estimateMin,
  };
}
