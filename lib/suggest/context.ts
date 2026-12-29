import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { normalize } from "../similarTasks";
import { recentSuggestions } from "./store";
import { LIMITS } from "./model";

/**
 * AIのおすすめ(#401)を選ぶ材料。AIが MCP の get_suggestion_context で読む。
 * 規則で候補を絞って渡し、どれを出すか・なぜ今か・次の一歩はAIが決める
 */

/** 候補の数の上限(AIが読む量を抑える) */
const MAX_CANDIDATES = 30;
const MAX_REPEATED = 15;
const MAX_LAST_YEAR = 20;

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

export interface Candidate {
  id: string;
  seq: number;
  title: string;
  status: string;
  project: string | null;
  priority: number | null;
  dueDate: string | null;
  scheduledDate: string | null;
  /** 最後に更新されてからの日数 */
  daysUntouched: number;
  /** 候補にした理由 */
  why: string[];
}

export interface Repeated {
  title: string;
  times: number;
  /** 済ませた間隔の平均(日) */
  everyDays: number;
  lastDone: string;
  daysSince: number;
}

export interface SuggestionContext {
  today: string;
  weekday: string;
  limits: typeof LIMITS;
  rules: string[];
  candidates: Candidate[];
  repeated: Repeated[];
  lastYear: { title: string; doneOn: string }[];
  recent: { kind: string; title: string; state: string; batch: string }[];
}

const localDate = (iso: string) => new Date(iso).toLocaleDateString("sv-SE");
const dayNum = (d: string) => Math.round(Date.parse(`${d}T00:00:00Z`) / 86400_000);
const addDays = (d: string, n: number) => new Date((dayNum(d) + n) * 86400_000).toISOString().slice(0, 10);

const RULES = [
  "リマインド(kind=remind)は candidates から3件まで選ぶ。why と締切・止まっている長さを見て、今やると効く物を選ぶ",
  "提案(kind=new)は2件まで。repeated(前回から間が空いた繰り返し)・lastYear(去年の今ごろに済ませた物)・季節から、まだタスクに無いことを出す",
  "reason は「なぜ今か」を1文で書く(200字まで)。step は15分でできる最初の一歩を書く(120字まで)",
  "recent で「要らない」(dismissed)と答えられた物と、同じ方向の物は出さない。「後で」(later)は数日空けてから出す",
  "根拠の無い思い付きは出さない。材料が少ない日は、件数を減らしてよい(0件なら add_suggestions を呼ばない)",
];

/** 今あるタスクのうち、リマインドの候補(人間担当・寝かせていない物) */
function candidates(today: string, now: Date): Candidate[] {
  const rows = getDb().all<{
    id: string;
    seq: number;
    title: string;
    status: string;
    project: string | null;
    priority: number | null;
    due_date: string | null;
    scheduled_date: string | null;
    updated_at: string;
    created_at: string;
  }>(sql`SELECT id, seq, title, status, project, priority, due_date, scheduled_date, updated_at, created_at FROM tasks
    WHERE status IN ('inbox', 'backlog', 'todo', 'doing') AND talk IS NULL AND assignee_type != 'ai'`);
  const soon = addDays(today, 7);
  const out: (Candidate & { rank: number })[] = [];
  for (const r of rows) {
    const overdue = !!r.due_date && r.due_date < today;
    // 浮上日が先 = 意図的に寝かせた物。締切を過ぎていれば寝かせていても出す
    if (r.scheduled_date && r.scheduled_date > today && !overdue) continue;
    const untouched = Math.floor((now.getTime() - Date.parse(r.updated_at)) / 86400_000);
    const why: string[] = [];
    let rank = 9;
    if (overdue) {
      why.push(`締切を過ぎている(${r.due_date})`);
      rank = 0;
    } else if (r.due_date && r.due_date <= soon) {
      why.push(`締切が7日以内(${r.due_date})`);
      rank = 1;
    }
    if (r.priority !== null && r.priority <= 1) {
      why.push(`優先度が高い(P${r.priority})`);
      rank = Math.min(rank, 2);
    }
    if (r.status === "doing" && untouched >= 7) {
      why.push(`作業中のまま${untouched}日`);
      rank = Math.min(rank, 3);
    } else if (untouched >= 14) {
      why.push(`${untouched}日触っていない`);
      rank = Math.min(rank, 4);
    }
    if (r.status === "inbox" && Math.floor((now.getTime() - Date.parse(r.created_at)) / 86400_000) >= 7) {
      why.push("Inbox に7日以上");
      rank = Math.min(rank, 5);
    }
    if (why.length === 0) continue;
    out.push({
      id: r.id,
      seq: r.seq,
      title: r.title,
      status: r.status,
      project: r.project,
      priority: r.priority,
      dueDate: r.due_date,
      scheduledDate: r.scheduled_date,
      daysUntouched: untouched,
      why,
      rank,
    });
  }
  return out
    .sort((a, b) => a.rank - b.rank || (a.dueDate ?? "9").localeCompare(b.dueDate ?? "9") || b.daysUntouched - a.daysUntouched)
    .slice(0, MAX_CANDIDATES)
    .map(({ rank: _rank, ...c }) => c);
}

interface DoneRow {
  title: string;
  completed_at: string;
}

/** 済ませた人間のタスク(繰り返しの設定で自動で次が出る物は除く) */
function doneRows(since: string): DoneRow[] {
  return getDb().all<DoneRow>(sql`SELECT title, coalesce(completed_at, json_extract(talk, '$.completedAt')) AS completed_at FROM tasks
    WHERE (status = 'done' OR talk IS NOT NULL) AND coalesce(completed_at, json_extract(talk, '$.completedAt')) >= ${since}
      AND assignee_type != 'ai' AND recur IS NULL AND recur_from IS NULL
    ORDER BY 2`);
}

function openTitleKeys(): Set<string> {
  return new Set(
    getDb()
      .all<{ title: string }>(sql`SELECT title FROM tasks WHERE status IN ('inbox', 'backlog', 'todo', 'doing', 'waiting') AND talk IS NULL`)
      .map((r) => normalize(r.title))
  );
}

/** 2回以上済ませた物のうち、いつもの間隔の8割を過ぎ、今はタスクに無い物 */
function repeated(today: string, now: Date, open: Set<string>): Repeated[] {
  const groups = new Map<string, { title: string; days: string[] }>();
  for (const r of doneRows(new Date(now.getTime() - 730 * 86400_000).toISOString())) {
    const key = normalize(r.title);
    if (!key || open.has(key)) continue;
    const g = groups.get(key) ?? { title: r.title, days: [] };
    const d = localDate(r.completed_at);
    if (g.days.at(-1) !== d) g.days.push(d);
    g.title = r.title;
    groups.set(key, g);
  }
  const out: (Repeated & { ratio: number })[] = [];
  for (const g of groups.values()) {
    if (g.days.length < 2) continue;
    const gaps = g.days.slice(1).map((d, i) => dayNum(d) - dayNum(g.days[i]));
    const every = Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length);
    if (every < 7) continue;
    const last = g.days.at(-1)!;
    const since = dayNum(today) - dayNum(last);
    if (since < every * 0.8) continue;
    out.push({ title: g.title, times: g.days.length, everyDays: every, lastDone: last, daysSince: since, ratio: since / every });
  }
  return out
    .sort((a, b) => b.ratio - a.ratio)
    .slice(0, MAX_REPEATED)
    .map(({ ratio: _ratio, ...r }) => r);
}

/** 去年の今ごろ(2週前〜1か月先)に済ませた物のうち、今はタスクに無い物 */
function lastYear(today: string, open: Set<string>): { title: string; doneOn: string }[] {
  const from = addDays(today, -365 - 14);
  const to = addDays(today, -365 + 30);
  const seen = new Set<string>();
  const out: { title: string; doneOn: string }[] = [];
  for (const r of doneRows(new Date(`${from}T00:00:00`).toISOString())) {
    const d = localDate(r.completed_at);
    if (d > to) break;
    const key = normalize(r.title);
    if (!key || open.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push({ title: r.title, doneOn: d });
  }
  return out.slice(0, MAX_LAST_YEAR);
}

export function suggestionContext(today: string, now = new Date()): SuggestionContext {
  const open = openTitleKeys();
  return {
    today,
    weekday: WEEKDAYS[new Date(`${today}T00:00:00Z`).getUTCDay()],
    limits: LIMITS,
    rules: RULES,
    candidates: candidates(today, now),
    repeated: repeated(today, now, open),
    lastYear: lastYear(today, open),
    recent: recentSuggestions(30, now).map((s) => ({ kind: s.kind, title: s.title, state: s.state, batch: s.batch })),
  };
}
