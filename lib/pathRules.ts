/**
 * 道筋(#1757)の形と、書く時の決まり。画面(ブラウザ)からも読むので、データベースに触れない。
 *
 * 道筋は「何に困っていたか → 考えた案 → 決めた事 → だから次は何か」を1段として、目的から今までを並べた物。
 * 短い言葉を線でつないだ図では「何の事か」が分からなかったので、文を主にし、線と枝は文の横に添える形を人間が選んだ。
 * 案には必ず「何の事か」を書き、選ばなかった訳の記録が無い時は、作らずに「訳は残っていません」と出す
 */

/** chosen=選んだ / dropped=やめた / rest=今は休み / elsewhere=別の所で続く / open=考え中(まだ決めていない) */
export const FATES = ["chosen", "dropped", "rest", "elsewhere", "open"] as const;
export type Fate = (typeof FATES)[number];
export const FATE_LABELS: Record<Fate, string> = { chosen: "選んだ", dropped: "やめた", rest: "今は休み", elsewhere: "別の所で続く", open: "考え中" };
/** 訳の前に出す言葉 */
export const WHY_LABELS: Record<Fate, string> = { chosen: "なぜ選んだか", dropped: "やめた訳", rest: "休みにした訳", elsewhere: "今は", open: "気を付ける事" };
export const NO_WHY = "訳は残っていません。";
/** 訳の記録が無い事を、画面に書くか。考え中の案と、別の所で続く案は、訳が無くてもおかしくない */
export const saysNoWhy = (i: Pick<PathIdea, "fate" | "why">): boolean => !i.why && (i.fate === "chosen" || i.fate === "dropped" || i.fate === "rest");

export interface PathIdea {
  fate: Fate;
  name: string;
  /** 何の事か。初めて読む人にも分かる文 */
  what: string;
  /** 訳。記録が無ければ null */
  why: string | null;
  /** 今は休みの案を、いつ・何があったら戻すか */
  back: string | null;
}
/** 人間の言葉。タスクの記録に有る物だけ(lib/paths.ts が確かめる) */
export interface PathSaid {
  seq: number;
  text: string;
  at: string;
}
/** 同じころの別の話。畳んで出す */
export interface PathAside {
  title: string;
  story: string;
  ideas: PathIdea[];
}
export interface PathStepBody {
  /** 30秒で読む1行 */
  line: string;
  /** その時の問い */
  ask: string;
  from: string;
  to: string | null;
  /** 何に困っていたか。1つが1段落 */
  story: string[];
  ideas: PathIdea[];
  decided: string | null;
  /** だから、次は */
  next: string | null;
  seqs: number[];
  said: PathSaid[];
  aside: PathAside | null;
}
/** この先にする事 */
export interface PathAhead {
  when: string;
  what: string;
  detail: string | null;
}

export const PATH_LIMITS = {
  title: 45,
  purpose: 100,
  line: 30,
  ask: 45,
  story: 260,
  stories: 3,
  ideas: 7,
  name: 30,
  what: 180,
  /** 「何の事か」は、これより短いと言い換えにしかならない */
  whatMin: 15,
  why: 180,
  back: 100,
  decided: 220,
  next: 180,
  said: 3,
  saidText: 200,
  seqs: 8,
  ahead: 3,
  aheadWhen: 24,
  aheadWhat: 40,
  aheadDetail: 140,
  steps: 20,
} as const;
const L = PATH_LIMITS;

export class PathError extends Error {}

const flat = (v: unknown): string => (typeof v === "string" ? v.replace(/\s*\n\s*/g, " ").trim() : "");
function line(v: unknown, label: string, max: number, need = true): string {
  const s = flat(v);
  if (!s && need) throw new PathError(`${label}を書いてください`);
  if (s.length > max) throw new PathError(`${label}は${max}字までです(今は${s.length}字)`);
  return s;
}
const orNull = (s: string): string | null => s || null;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** 暦にある日付か(2/30 のような日を断る) */
export const realDay = (s: string): boolean => {
  const d = new Date(`${s}T00:00:00Z`);
  return DAY.test(s) && !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
};
function list(v: unknown, label: string, max: number): unknown[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new PathError(`${label}は配列で渡してください`);
  if (v.length > max) throw new PathError(`${label}は${max}件までです`);
  return v;
}

const parseIdeas = (v: unknown): PathIdea[] => list(v, "案(ideas)", L.ideas).map(parseIdea);
function parseIdea(v: unknown, i: number): PathIdea {
  const o = (v ?? {}) as Record<string, unknown>;
  const at = `案の${i + 1}件目の`;
  if (!FATES.includes(o.fate as Fate)) throw new PathError(`${at} fate は ${FATES.join(" / ")} のどれかです`);
  const what = line(o.what, `${at}「何の事か」(what)`, L.what);
  if (what.length < L.whatMin) throw new PathError(`${at}「何の事か」(what)が短すぎます。初めて読む人にも分かる文で書いてください(${L.whatMin}字から)`);
  const back = orNull(line(o.back, `${at}「戻す時」(back)`, L.back, false));
  if (back && o.fate !== "rest") throw new PathError(`${at}「戻す時」(back)は、今は休み(rest)の案にだけ書けます`);
  return { fate: o.fate as Fate, name: line(o.name, `${at}名前(name)`, L.name), what, why: orNull(line(o.why, `${at}訳(why)`, L.why, false)), back };
}

/** AI が渡した1段を、形にする。人間の言葉(said)は、時刻がまだ付かない */
export function parseStep(v: unknown): Omit<PathStepBody, "said"> & { said: { seq: number; text: string }[] } {
  const o = (v ?? {}) as Record<string, unknown>;
  const from = flat(o.from);
  const to = flat(o.to) || null;
  if (!realDay(from) || (to && !realDay(to))) throw new PathError("from と to は、YYYY-MM-DD の日付で書いてください");
  if (to && to < from) throw new PathError("to は、from より後の日付にしてください");
  const story = (typeof o.story === "string" ? [o.story] : list(o.story, "何に困っていたか(story)", L.stories)).map((s) => line(s, "何に困っていたか(story)の1段落", L.story));
  if (!story.length) throw new PathError("何に困っていたか(story)を書いてください");
  const seqs = list(o.tasks, "元のタスク(tasks)", L.seqs).map((n) => Number(String(n).replace(/^#/, "")));
  if (!seqs.length || seqs.some((n) => !Number.isInteger(n) || n <= 0)) throw new PathError("元のタスク(tasks)の番号を、1件から書いてください");
  const said = list(o.said, "人間の言葉(said)", L.said).map((s) => {
    const q = (s ?? {}) as Record<string, unknown>;
    const seq = Number(String(q.task ?? "").replace(/^#/, ""));
    if (!Number.isInteger(seq) || seq <= 0) throw new PathError("人間の言葉(said)には、task の番号が要ります");
    return { seq, text: line(q.text, "人間の言葉(said)", L.saidText) };
  });
  return {
    line: line(o.line, "30秒で読む1行(line)", L.line),
    ask: line(o.ask, "その時の問い(ask)", L.ask),
    from,
    to: to === from ? null : to,
    story,
    ideas: parseIdeas(o.ideas),
    decided: orNull(line(o.decided, "決めた事(decided)", L.decided, false)),
    next: orNull(line(o.next, "だから次は(next)", L.next, false)),
    seqs: [...new Set(seqs)],
    said,
    aside: o.aside ? parseAside(o.aside as Record<string, unknown>) : null,
  };
}
const parseAside = (o: Record<string, unknown>): PathAside => ({
  title: line(o.title, "別の話(aside)の題名(title)", L.ask),
  story: line(o.story, "別の話(aside)の中身(story)", L.story),
  ideas: parseIdeas(o.ideas),
});

export function parseAhead(v: unknown): PathAhead[] {
  return list(v, "この先(ahead)", L.ahead).map((a) => {
    const o = (a ?? {}) as Record<string, unknown>;
    return {
      when: line(o.when, "この先の「いつ・だれが」(when)", L.aheadWhen),
      what: line(o.what, "この先の「何をする」(what)", L.aheadWhat),
      detail: orNull(line(o.detail, "この先の説明(detail)", L.aheadDetail, false)),
    };
  });
}

export const parseTitle = (v: unknown): string => line(v, "題名(title)", L.title);
export const parsePathPurpose = (v: unknown): string => line(v, "目的(purpose)", L.purpose);

const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
/** 段の日付。年をまたぐ時と、今年でない時は、年も出す */
export function pathWhen(s: Pick<PathStepBody, "from" | "to">, thisYear: number): string {
  const y = (d: string) => (Number(d.slice(0, 4)) === thisYear ? "" : `${d.slice(0, 4)}年 `);
  if (!s.to) return `${y(s.from)}${md(s.from)}`;
  return `${y(s.from)}${md(s.from)}〜${s.to.slice(0, 4) === s.from.slice(0, 4) ? "" : y(s.to) || `${s.to.slice(0, 4)}年 `}${md(s.to)}`;
}

/** 図の行に付ける枝。選んだ案は太い道そのもので、考え中の案はまだ道なので、出さない */
export const twigs = (s: Pick<PathStepBody, "ideas">): PathIdea[] => s.ideas.filter((i) => i.fate !== "chosen" && i.fate !== "open");

export interface PathTaskRef {
  id: string;
  seq: number;
  title: string;
  label: string;
  tone: string;
}
/** 画面とAIに返す、1本の道筋 */
export interface PathView {
  id: number;
  title: string;
  purpose: string;
  /** 段の番号は、並びの順(1から) */
  steps: PathStepBody[];
  ahead: PathAhead[];
  tasks: PathTaskRef[];
  /** 出てくるタスクに、まだ済んでいない物があるか。あれば、最後の段が「いまここ」 */
  open: boolean;
  /** 最後に見直した後に来た、人間の答えと返信の数。まだ道筋に入っていない */
  waiting: number;
  checkedAt: string;
  updatedAt: string;
}
/** 頭の地図とタスクの詳細から、道筋を開くための1行 */
export interface PathLink {
  id: number;
  title: string;
  steps: number;
  /** タスクの詳細から開く時の、そのタスクが最後に出てくる段 */
  no: number | null;
}
export const pathHref = (l: { id: number; no?: number | null }): string => `/paths/${l.id}${l.no ? `#step-${l.no}` : ""}`;
