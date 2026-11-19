/**
 * 言葉の表(#766)の形と、送られた欄の確かめ方。画面でも使うので、台帳を読まないこのファイルに置く(読み書きは store.ts)
 */

/** 共通の表(TODO アプリと AI の仕事の言葉)。ほかの表は AI のセッション名で持つ */
export const COMMON_KB = "common";

export type TermStatus = "approved" | "draft";

export interface GlossaryTerm {
  id: number;
  /** "common" か AI のセッション名(claude-code:haruki など) */
  kb: string;
  term: string;
  /** 指す物 */
  means: string;
  /** 指さない物 */
  notMeans: string | null;
  example: string | null;
  /** 旧称(前の呼び名) */
  former: string[];
  status: TermStatus;
  /** 直す案の時、直す先の言葉 */
  replacesId: number | null;
  /** AI の案の訳 */
  reason: string | null;
  proposedBy: string | null;
  proposedAt: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  updatedAt: string;
  updatedBy: string;
}

/** 文の長さ・数の上限。毎回読む量を抑えるため、指す物・指さない物は短めにする(#688) */
export const LIMITS = {
  term: 40,
  means: 200,
  notMeans: 200,
  example: 150,
  former: 5,
  formerEach: 40,
  reason: 300,
  /** 1回の案で出せる言葉の数(会社のリポジトリの表を移す時に、まとめて出せるように) */
  perCall: 50,
  /** 1つの表に入る言葉の数(案を含む) */
  perKb: 200,
} as const;

export class GlossaryInputError extends Error {}

export interface TermInput {
  term?: unknown;
  means?: unknown;
  notMeans?: unknown;
  example?: unknown;
  former?: unknown;
}

export interface CleanTerm {
  term: string;
  means: string;
  notMeans: string | null;
  example: string | null;
  former: string[];
}

function text(v: unknown, label: string, max: number, required: boolean): string | null {
  if (v === undefined || v === null) {
    if (required) throw new GlossaryInputError(`${label}を書いてください`);
    return null;
  }
  if (typeof v !== "string") throw new GlossaryInputError(`${label}は文字で渡してください`);
  // 改行は1行にまとめる(毎回届く行を、1語1行に保つ)
  const t = v.replace(/\s*\n\s*/g, " ").trim();
  if (!t) {
    if (required) throw new GlossaryInputError(`${label}を書いてください`);
    return null;
  }
  if (t.length > max) throw new GlossaryInputError(`${label}は${max}字までです(今は${t.length}字)`);
  return t;
}

/** 旧称は配列か「、」「,」区切りの文字で受ける。重なりと空は落とす */
export function cleanFormer(v: unknown, term?: string): string[] {
  if (v === undefined || v === null || v === "") return [];
  const raw = Array.isArray(v) ? v : typeof v === "string" ? v.split(/[、,，]/) : null;
  if (!raw) throw new GlossaryInputError("旧称は文字の配列か、「、」区切りの文字で渡してください");
  const out: string[] = [];
  for (const x of raw) {
    if (typeof x !== "string") throw new GlossaryInputError("旧称は文字で渡してください");
    const t = x.trim();
    if (!t || out.includes(t) || t === term) continue;
    if (t.length > LIMITS.formerEach) throw new GlossaryInputError(`旧称は1つ${LIMITS.formerEach}字までです: ${t}`);
    out.push(t);
  }
  if (out.length > LIMITS.former) throw new GlossaryInputError(`旧称は${LIMITS.former}つまでです`);
  return out;
}

/** 言葉1つを確かめる(新しく足す・案を出す時)。直す時は cleanPatch で、送られた欄だけを確かめる */
export function cleanTerm(input: TermInput): CleanTerm {
  const term = text(input.term, "言葉", LIMITS.term, true)!;
  return {
    term,
    means: text(input.means, "指す物", LIMITS.means, true)!,
    notMeans: text(input.notMeans, "指さない物", LIMITS.notMeans, false),
    example: text(input.example, "例", LIMITS.example, false),
    former: cleanFormer(input.former, term),
  };
}

export function cleanPatch(input: TermInput): Partial<CleanTerm> {
  const out: Partial<CleanTerm> = {};
  if (input.term !== undefined) out.term = text(input.term, "言葉", LIMITS.term, true)!;
  if (input.means !== undefined) out.means = text(input.means, "指す物", LIMITS.means, true)!;
  if (input.notMeans !== undefined) out.notMeans = text(input.notMeans, "指さない物", LIMITS.notMeans, false);
  if (input.example !== undefined) out.example = text(input.example, "例", LIMITS.example, false);
  if (input.former !== undefined) out.former = cleanFormer(input.former, out.term);
  return out;
}

export function cleanReason(v: unknown): string | null {
  return text(v, "案の訳", LIMITS.reason, false);
}

/**
 * AI に毎回届ける1行。欄の名前を JSON の鍵にせず、1語1行の文にする(毎回読む量を抑える。#688)。
 * 例: 「報告待ち — AI が報告し、人間が選ぶ前のタスク。指さない: 人間の返事待ち。旧称: 検収待ち」
 */
export function termLine(t: Pick<GlossaryTerm, "term" | "means" | "notMeans" | "example" | "former">): string {
  return [
    `${t.term} — ${t.means}`,
    t.notMeans ? `指さない: ${t.notMeans}` : "",
    t.example ? `例: ${t.example}` : "",
    t.former.length ? `旧称: ${t.former.join("、")}` : "",
  ]
    .filter(Boolean)
    .join("。");
}

/** 中身が同じか(承認済みの言葉と同じ案は、出しても意味が無い) */
export function sameContent(a: CleanTerm | GlossaryTerm, b: CleanTerm | GlossaryTerm): boolean {
  return (
    a.term === b.term &&
    a.means === b.means &&
    (a.notMeans ?? null) === (b.notMeans ?? null) &&
    (a.example ?? null) === (b.example ?? null) &&
    a.former.join("\u0000") === b.former.join("\u0000")
  );
}

const norm = (s: string) => s.normalize("NFKC").toLowerCase();

/**
 * 言葉で探す(画面とサーバーで同じ決まりにする)。空白で区切った語を、すべて含む物を返す。
 * 言葉・旧称がそのまま同じ物を先に、言葉・旧称に含む物を次に、指す物・指さない物・例にだけ含む物を後に並べる。
 * 同じ順位の中は、共通の表を先に、次に足した順
 */
export function rankTerms<T extends Pick<GlossaryTerm, "id" | "kb" | "term" | "means" | "notMeans" | "example" | "former">>(terms: T[], q: string): T[] {
  const words = norm(q).split(/\s+/).filter(Boolean);
  if (!words.length) return terms;
  const whole = words.join(" ");
  const scored: { t: T; score: number }[] = [];
  for (const t of terms) {
    const names = [t.term, ...t.former].map(norm);
    const body = [t.means, t.notMeans ?? "", t.example ?? ""].map(norm).join("\n");
    const hay = `${names.join("\n")}\n${body}`;
    if (!words.every((w) => hay.includes(w))) continue;
    const score = names.includes(whole) ? 0 : words.every((w) => names.some((n) => n.includes(w))) ? 1 : 2;
    scored.push({ t, score });
  }
  const order = (kb: string) => (kb === COMMON_KB ? 0 : 1);
  return scored.sort((a, b) => a.score - b.score || order(a.t.kb) - order(b.t.kb) || a.t.id - b.t.id).map((s) => s.t);
}
