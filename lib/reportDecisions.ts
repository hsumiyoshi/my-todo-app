/**
 * 報告に付ける「決める事」と、押して作る短い返事(#1625)。
 *
 * 人間は「報告と判断の距離を縮め、すぐ選んで押すだけにしたい」と頼み、質問702で「1ア 2ア 3イ」を選んだ。
 * - 選択肢は、報告した AI が報告と一緒に書く(complete_task の decisions)。待たずに押せるように
 * - 人間は、決める事ごとに、選択肢・聞き返す・あとで のどれかを押す。返事は「1ア 2イ」の短い形になる
 * - 記号の意味は、短い返事の下に添えて AI へ渡す。人間の画面には出さない(stripLegend)
 * - 返事の文は、サーバーが報告の選択肢から作る。画面が古くても、違う意味の返事にならない
 *
 * 画面とテストからも読むので、データベースに触れない
 */

export interface Decision {
  /** 決める事(1行) */
  ask: string;
  /** 選択肢(1行ずつ)。画面では、ア・イ・ウ・エの記号を付ける */
  options: string[];
  /** 勧める選択肢の番号(0から)。勧めが無い時は null */
  pick: number | null;
  /** なぜ勧めるか(1行)。勧めが無い時は null */
  why: string | null;
}

/** 人間が押した物。決める事1つに1つ: 選択肢の番号・聞き返す言葉の番号・あとで */
export type Pick = { opt: number } | { back: number } | { later: true };

export const MARKS = ["ア", "イ", "ウ", "エ"] as const;
/** 「聞き返す」のボタン。どの報告にも同じ物を出す(覚えて押せるように) */
export const ASK_BACK = ["もっと分かりやすく", "違いは何?", "ほかの案も"] as const;
export const LATER_LABEL = "あとで";

export const DECISIONS_MAX = 5;
export const OPTIONS_MIN = 2;
export const OPTIONS_MAX = MARKS.length;
export const ASK_MAX = 80;
export const OPTION_MAX = 60;
export const WHY_MAX = 80;
/** 選んだ返事に添える一言の上限(字) */
export const NOTE_MAX = 2000;
/** 「何のため」の1行の上限(字) */
export const PURPOSE_MAX = 60;

/** 記号の意味の見出し。この下は AI のための文で、人間の画面には出さない */
export const LEGEND_HEAD = "【記号の意味】";

/**
 * 報告の選択肢で決めさせない話。本番に出す許可は、質問(ask_human)で聞く決まり(#1062・#1261)。
 * 報告の返事を許可に数えると、「本番に出す」の答えを人間がした記録が、質問の側に残らない
 */
const NEEDS_QUESTION = ["本番に出", "本番へ出", "本番に反映", "本番へ反映", "デプロイ", "deploy"];

const line = (v: unknown): string => (typeof v === "string" ? v.replace(/\s*\n\s*/g, " ").trim() : "");
const norm = (s: string) => s.normalize("NFKC").toLowerCase();

/**
 * AI が渡した decisions を確かめて、保存する形にする。形が違えば、直し方の文を返す(報告は受け付けない)。
 * 渡していない時と、空の配列は []
 */
export function parseDecisions(input: unknown): { decisions: Decision[] } | { error: string } {
  if (input === undefined || input === null) return { decisions: [] };
  if (!Array.isArray(input)) return { error: "decisions は配列で渡してください" };
  if (input.length > DECISIONS_MAX) return { error: `decisions は${DECISIONS_MAX}つまでです。今すぐ決めなくてよい事は、次の報告に回してください` };
  const decisions: Decision[] = [];
  for (const [i, raw] of input.entries()) {
    const at = `decisions の${i + 1}つ目`;
    const d = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const ask = line(d.ask);
    if (!ask) return { error: `${at}: ask(決める事)を1行で書いてください` };
    if (ask.length > ASK_MAX) return { error: `${at}: ask は${ASK_MAX}字までです` };
    const options = Array.isArray(d.options) ? d.options.map(line) : [];
    if (options.length < OPTIONS_MIN || options.length > OPTIONS_MAX) return { error: `${at}: options は${OPTIONS_MIN}〜${OPTIONS_MAX}個にしてください` };
    if (options.some((o) => !o)) return { error: `${at}: 空の選択肢があります` };
    if (options.some((o) => o.length > OPTION_MAX)) return { error: `${at}: 選択肢は${OPTION_MAX}字までです。訳は報告の文に書いてください` };
    if (new Set(options.map(norm)).size !== options.length) return { error: `${at}: 同じ選択肢が2つあります` };
    const asked = [ask, ...options].find((s) => NEEDS_QUESTION.some((w) => norm(s).includes(w)));
    if (asked) return { error: `${at}: 本番に出す許可は、報告の選択肢では聞けません。ask_human で聞いてください(許可に数えるのは、質問への人間の答えだけ)` };
    const recommended = line(d.recommended);
    const why = line(d.recommended_reason);
    if (!recommended !== !why) return { error: `${at}: recommended(勧める選択肢)と recommended_reason(訳)は、一緒に渡してください` };
    const pick = recommended ? options.indexOf(recommended) : -1;
    if (recommended && pick < 0) return { error: `${at}: recommended は、options の1つと同じ文で書いてください` };
    if (why.length > WHY_MAX) return { error: `${at}: recommended_reason は${WHY_MAX}字までです` };
    decisions.push({ ask, options, pick: pick < 0 ? null : pick, why: why || null });
  }
  return { decisions };
}

/** データベースに残した decisions を読む。形の違う物は捨てる(古い記録・手で直した記録で、画面を壊さない) */
export function readDecisions(stored: unknown): Decision[] {
  if (!Array.isArray(stored)) return [];
  const ok = stored.every((d) => {
    const v = d as Partial<Decision> | null;
    return !!v && typeof v.ask === "string" && Array.isArray(v.options) && v.options.length >= OPTIONS_MIN && v.options.length <= OPTIONS_MAX && v.options.every((o) => typeof o === "string");
  });
  if (!ok) return [];
  return (stored as Decision[]).map((d) => ({
    ask: d.ask,
    options: d.options,
    pick: typeof d.pick === "number" && d.pick >= 0 && d.pick < d.options.length ? d.pick : null,
    why: typeof d.why === "string" ? d.why : null,
  }));
}

/** 「何のため」の1行を確かめる。渡していない時は undefined(変えない) */
export function parsePurpose(input: unknown): { purpose: string | undefined } | { error: string } {
  if (input === undefined || input === null) return { purpose: undefined };
  const purpose = line(input);
  if (!purpose) return { error: "purpose は、何のためのタスクかを1行で書いてください" };
  if (purpose.length > PURPOSE_MAX) return { error: `purpose は${PURPOSE_MAX}字までです` };
  return { purpose };
}

/** 押した物が、その決める事に合うか */
export function validPick(d: Decision, p: unknown): p is Pick {
  if (!p || typeof p !== "object") return false;
  const v = p as { opt?: unknown; back?: unknown; later?: unknown };
  const given = [v.opt !== undefined, v.back !== undefined, v.later !== undefined].filter(Boolean).length;
  if (given !== 1) return false;
  if (v.opt !== undefined) return Number.isInteger(v.opt) && (v.opt as number) >= 0 && (v.opt as number) < d.options.length;
  if (v.back !== undefined) return Number.isInteger(v.back) && (v.back as number) >= 0 && (v.back as number) < ASK_BACK.length;
  return v.later === true;
}

const short = (p: Pick): string => ("opt" in p ? MARKS[p.opt] : "back" in p ? `「${ASK_BACK[p.back]}」` : LATER_LABEL);

/** 短い返事。例「1ア 2「違いは何?」 3あとで」。まだ押していない物(null)は飛ばす(画面の下の欄が、押すたびに出す) */
export function shortReply(picks: readonly (Pick | null)[]): string {
  return picks.flatMap((p, i) => (p ? [`${i + 1}${short(p)}`] : [])).join(" ");
}

/** 勧めのとおりの押し方。勧めの無い決める事が1つでもあれば null(まとめて送るボタンを出さない) */
export function recommendedPicks(decisions: readonly Decision[]): Pick[] | null {
  if (decisions.length === 0 || decisions.some((d) => d.pick === null)) return null;
  return decisions.map((d) => ({ opt: d.pick! }));
}

const meaning = (d: Decision, p: Pick): string => {
  if ("opt" in p) return `${MARKS[p.opt]}「${d.options[p.opt]}」で進める`;
  if ("back" in p) return `聞き返し「${ASK_BACK[p.back]}」。まだ決めていない。答えてから、もう一度選んでもらう`;
  return "あとで決める。この件は進めず、次の報告でもう一度出す";
};

/**
 * AI へ渡す返事の文。1行目が短い返事で、下に記号の意味を添える。
 * 決める事の全部に、合う物を押していなければ、訳を返す
 */
export function composeReply(decisions: readonly Decision[], picks: unknown, note?: unknown): { text: string } | { error: string } {
  if (decisions.length === 0) return { error: "この報告には、選ぶ物がありません" };
  if (!Array.isArray(picks) || picks.length !== decisions.length || !picks.every((p, i) => validPick(decisions[i], p))) {
    return { error: "選んだ物が、今の報告と合いません。読み直して、もう一度選んでください" };
  }
  const extra = typeof note === "string" ? note.trim() : "";
  if (extra.length > NOTE_MAX) return { error: `添える文は${NOTE_MAX}字までです` };
  const chosen = picks as Pick[];
  const legend = decisions.map((d, i) => `${i + 1}. ${d.ask} → ${meaning(d, chosen[i])}`);
  return { text: [shortReply(chosen), ...(extra ? [extra] : []), "", LEGEND_HEAD, ...legend].join("\n") };
}

/**
 * 人間の画面に出す文から、記号の意味を外す(人間は「短い形だけでいい」と答えた)。
 * 意味の行(「1. 」から続く行)だけを外し、その後にデータベースが足した行(日課の引き継ぎなど)は残す
 */
export function stripLegend(text: string): string {
  const i = text.indexOf(`\n${LEGEND_HEAD}\n`);
  if (i < 0) return text;
  const rest = text.slice(i + LEGEND_HEAD.length + 2).split("\n");
  let n = 0;
  while (n < rest.length && rest[n].startsWith(`${n + 1}. `) && rest[n].includes(" → ")) n++;
  if (n === 0) return text;
  const tail = rest.slice(n).join("\n").trim();
  const head = text.slice(0, i).trimEnd();
  return tail ? `${head}\n${tail}` : head;
}
