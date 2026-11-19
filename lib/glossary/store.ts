import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { getAiAliases } from "../aliases";
import { aiDisplayName } from "../aiName";
import type { Actor } from "../auth";
import {
  type CleanTerm,
  cleanPatch,
  cleanReason,
  cleanTerm,
  COMMON_KB,
  type GlossaryTerm,
  GlossaryInputError,
  LIMITS,
  rankTerms,
  sameContent,
  type TermInput,
  termLine,
} from "./model";

export * from "./model";

/**
 * 言葉の表(#766): どの AI も、同じ意味で言葉を使うための表。人間(Haruki)が決めた形:
 * - 共通の表(TODO アプリと AI の仕事の言葉)と、AI ごとの表(その AI の持ち場の言葉)の二本立て
 * - AI は仕事の初めに、共通の表と自分の表を毎回受け取る(start_session の glossary)。ほかの AI の表は、探す時だけ見る
 * - 定義を決めるのは人間。AI は案を出し、人間が画面で承認してから表に入る。人間は画面で直せる
 * 読むのはどの鍵でもよい。案を出すのは AI(共通の表か、自分の表だけ)。承認・直す・消すのは人間だけ(API で断る)
 */

type Row = {
  id: number;
  kb: string;
  term: string;
  means: string;
  not_means: string | null;
  example: string | null;
  former: string | null;
  status: string;
  replaces_id: number | null;
  reason: string | null;
  proposed_by: string | null;
  proposed_at: string | null;
  approved_by: string | null;
  approved_at: string | null;
  updated_at: string;
  updated_by: string;
};

const parseFormer = (v: string | null): string[] => {
  if (!v) return [];
  try {
    const a = JSON.parse(v);
    return Array.isArray(a) ? a.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
};

const toTerm = (r: Row): GlossaryTerm => ({
  id: r.id,
  kb: r.kb,
  term: r.term,
  means: r.means,
  notMeans: r.not_means,
  example: r.example,
  former: parseFormer(r.former),
  status: r.status === "draft" ? "draft" : "approved",
  replacesId: r.replaces_id,
  reason: r.reason,
  proposedBy: r.proposed_by,
  proposedAt: r.proposed_at,
  approvedBy: r.approved_by,
  approvedAt: r.approved_at,
  updatedAt: r.updated_at,
  updatedBy: r.updated_by,
});

const nowIso = () => new Date().toISOString();
const formerJson = (f: string[]) => (f.length ? JSON.stringify(f) : null);

/** AI のセッション名(その AI の表)。人間は自分の表を持たない */
export function kbOfActor(actor: Actor): string | null {
  return actor.startsWith("ai:") ? actor.slice(3) : null;
}

/** 表の名前(画面と AI への返事に出す)。共通か、AI の呼び名(事業AI など) */
export function kbName(kb: string, aliases: Record<string, string> = getAiAliases()): string {
  return kb === COMMON_KB ? "共通" : aiDisplayName(kb, aliases);
}

export function getTerm(id: number): GlossaryTerm | null {
  const r = getDb().get<Row>(sql`SELECT * FROM glossary_terms WHERE id = ${id}`);
  return r ? toTerm(r) : null;
}

function approvedByName(kb: string, term: string): GlossaryTerm | null {
  const r = getDb().get<Row>(sql`SELECT * FROM glossary_terms WHERE kb = ${kb} AND term = ${term} AND status = 'approved'`);
  return r ? toTerm(r) : null;
}

/** 表の言葉。並びは足した順(移した表の並びを保つ) */
export function listTerms(opts: { kb?: string; status?: "approved" | "draft" } = {}): GlossaryTerm[] {
  const rows = getDb().all<Row>(sql`SELECT * FROM glossary_terms ORDER BY id`);
  return rows.map(toTerm).filter((t) => (!opts.kb || t.kb === opts.kb) && (!opts.status || t.status === opts.status));
}

export function draftCount(): number {
  const r = getDb().get<{ n: number }>(sql`SELECT count(*) AS n FROM glossary_terms WHERE status = 'draft'`);
  return Number(r?.n ?? 0);
}

export interface KbSummary {
  id: string;
  name: string;
  approved: number;
  drafts: number;
}

/** 表の一覧。共通が先、次に呼び名のある AI(事業AI・開発AI…)、最後に呼び名の無い AI の表(言葉がある物だけ) */
export function listKbs(): KbSummary[] {
  const aliases = getAiAliases();
  const rows = getDb().all<{ kb: string; status: string; n: number }>(
    sql`SELECT kb, status, count(*) AS n FROM glossary_terms GROUP BY kb, status`
  );
  const ids = [COMMON_KB, ...Object.keys(aliases)];
  for (const r of rows) if (!ids.includes(r.kb)) ids.push(r.kb);
  const count = (kb: string, status: string) => Number(rows.find((r) => r.kb === kb && r.status === status)?.n ?? 0);
  return ids.map((id) => ({ id, name: kbName(id, aliases), approved: count(id, "approved"), drafts: count(id, "draft") }));
}

/**
 * 人間が選ぶ表を確かめる。表の id(common・セッション名)か、名前(共通・事業AI)で受ける。
 * 呼び名の無い AI の表は、言葉がすでにある物だけ選べる(打ち間違いで新しい表を作らない)
 */
export function resolveKbForHuman(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) throw new GlossaryInputError("どの表の言葉かを選んでください");
  const v = raw.trim();
  const hit = listKbs().find((k) => k.id === v || k.name === v);
  if (!hit) throw new GlossaryInputError(`その表はありません: ${v}`);
  return hit.id;
}

/** AI が出す案の表。省くか own なら自分の表、common(共通)なら共通の表。ほかの AI の表には出せない */
export function resolveKbForAi(raw: unknown, actor: Actor): string {
  const own = kbOfActor(actor);
  if (!own) throw new GlossaryInputError("案を出せるのは AI だけです(人間は画面で直接足せます)");
  if (raw === undefined || raw === null || raw === "" || raw === "own") return own;
  if (typeof raw !== "string") throw new GlossaryInputError("kb は文字で渡してください(common か own)");
  const v = raw.trim();
  if (v === COMMON_KB || v === "共通") return COMMON_KB;
  if (v === own || v === kbName(own)) return own;
  throw new GlossaryInputError(`ほかの AI の表(${v})には、案を出せません。共通(common)か、自分の表(own)に出してください`);
}

// --- 探す -------------------------------------------------------------------

/** 言葉で探す(すべての表から)。並べ方は rankTerms(画面と同じ決まり) */
export function searchTerms(q: string, opts: { kb?: string; includeDrafts?: boolean } = {}): GlossaryTerm[] {
  const all = listTerms({ kb: opts.kb }).filter((t) => opts.includeDrafts || t.status === "approved");
  return rankTerms(all, q);
}

// --- AI に毎回届ける ---------------------------------------------------------

export interface SessionGlossary {
  version: string;
  unchanged?: true;
  note?: string;
  common?: string[];
  own?: { name: string; terms: string[] };
  /** 自分が出して、人間がまだ承認していない案の数 */
  myDrafts?: number;
}

export const SESSION_NOTE =
  "言葉の表。この意味で言葉を使う(人間が承認した定義)。common は全部の AI、own は自分の持ち場の言葉。ほかの AI の言葉は glossary_search で探す。次の start_session に glossary_version を渡すと、変わっていない時は中身を省く";

/**
 * start_session に載せる言葉の表(共通の表と、自分の表)。承認した言葉だけを、1語1行で返す(#688 毎回読む量を抑える)。
 * knownVersion が今と同じなら、中身を省く(同じセッションで何度も start_session を呼ぶ時)。
 * 届ける物が何も無ければ null(表が空の間は、start_session の大きさを変えない)
 */
export function sessionGlossary(actor: Actor, knownVersion?: string): SessionGlossary | null {
  const own = kbOfActor(actor);
  const approved = listTerms({ status: "approved" });
  const common = approved.filter((t) => t.kb === COMMON_KB).map(termLine);
  const mine = own ? approved.filter((t) => t.kb === own).map(termLine) : [];
  const myDrafts = own
    ? Number(
        getDb().get<{ n: number }>(sql`SELECT count(*) AS n FROM glossary_terms WHERE status = 'draft' AND proposed_by = ${actor}`)?.n ?? 0
      )
    : 0;
  if (!common.length && !mine.length && !myDrafts) return null;
  const version = createHash("sha1")
    .update(JSON.stringify([own, common, mine]))
    .digest("hex")
    .slice(0, 10);
  const drafts = myDrafts ? { myDrafts } : {};
  if (knownVersion && knownVersion === version) return { version, unchanged: true, ...drafts };
  return {
    version,
    note: SESSION_NOTE,
    ...(common.length ? { common } : {}),
    ...(own && mine.length ? { own: { name: kbName(own), terms: mine } } : {}),
    ...drafts,
  };
}

// --- AI の案 -----------------------------------------------------------------

export interface ProposalInput extends TermInput {
  kb?: unknown;
  reason?: unknown;
  /** 直す先の言葉の id(言葉の名前を変える時。省くと、同じ表の同じ言葉を直す案になる) */
  replaces?: unknown;
}

export interface ProposeResult {
  proposed: { id: number; kb: string; term: string; kind: "new" | "change"; updated: boolean }[];
  skipped: { term: string; why: string }[];
}

function perKbCount(kb: string): number {
  return Number(getDb().get<{ n: number }>(sql`SELECT count(*) AS n FROM glossary_terms WHERE kb = ${kb}`)?.n ?? 0);
}

/**
 * AI が言葉の案を出す(1回で LIMITS.perCall 語まで)。どれかが通らなければ、どれも書かない。
 * - 同じ表に承認済みの同じ言葉があれば、その言葉を直す案になる(replaces を渡すと、名前を変える案にできる)
 * - 承認済みと中身が同じ案は出さない(skipped)
 * - 自分が前に出した、同じ言葉の案があれば、その案を書き換える(案が重ならない)
 */
export function proposeTerms(raw: unknown, actor: Actor): ProposeResult {
  if (!Array.isArray(raw) || !raw.length) throw new GlossaryInputError("terms を1語以上の配列で渡してください");
  if (raw.length > LIMITS.perCall) throw new GlossaryInputError(`1回に出せる案は${LIMITS.perCall}語までです`);
  const plan: {
    kb: string;
    clean: CleanTerm;
    reason: string | null;
    target: GlossaryTerm | null;
    own: GlossaryTerm | null;
  }[] = [];
  const skipped: ProposeResult["skipped"] = [];
  const drafts = listTerms({ status: "draft" }).filter((d) => d.proposedBy === actor);
  (raw as ProposalInput[]).forEach((it, i) => {
    const at = (m: string) => new GlossaryInputError(`${i + 1}語目: ${m}`);
    try {
      const kb = resolveKbForAi(it?.kb, actor);
      let clean = cleanTerm(it ?? {});
      const reason = cleanReason(it?.reason);
      let target: GlossaryTerm | null = null;
      if (it?.replaces !== undefined && it.replaces !== null && it.replaces !== "") {
        const id = Number(it.replaces);
        const t = Number.isInteger(id) ? getTerm(id) : null;
        if (!t || t.status !== "approved") throw at(`直す先の言葉(id ${String(it.replaces)})が、表にありません`);
        if (t.kb !== kb) throw at(`直す先の言葉は、${kbName(t.kb)}の表の言葉です。kb をそろえてください`);
        target = t;
      } else target = approvedByName(kb, clean.term);
      // 名前を変える案は、変えた先の名前がほかの言葉と重ならないか
      if (target && target.term !== clean.term && approvedByName(kb, clean.term))
        throw at(`「${clean.term}」は、${kbName(kb)}の表にもうあります`);
      if (plan.some((p) => p.kb === kb && p.clean.term === clean.term)) throw at(`「${clean.term}」が2回あります`);
      // 直す案で省いた欄(指さない物・例・旧称)は、今の中身のまま。消す時は空文字を渡す(省いただけで消えると、承認で黙って消える)
      if (target)
        clean = {
          ...clean,
          notMeans: it?.notMeans === undefined ? target.notMeans : clean.notMeans,
          example: it?.example === undefined ? target.example : clean.example,
          former: it?.former === undefined ? target.former.filter((f) => f !== clean.term) : clean.former,
        };
      if (target && sameContent(target, clean)) {
        skipped.push({ term: clean.term, why: "承認済みの言葉と同じ中身です" });
        return;
      }
      const own = drafts.find((d) => d.kb === kb && (target ? d.replacesId === target.id : d.replacesId === null && d.term === clean.term)) ?? null;
      plan.push({ kb, clean, reason, target, own });
    } catch (e) {
      if (e instanceof GlossaryInputError && !/^\d+語目: /.test(e.message)) throw at(e.message);
      throw e;
    }
  });
  // 表に入る数の上限(案を含む)
  const fresh = new Map<string, number>();
  for (const p of plan) if (!p.own) fresh.set(p.kb, (fresh.get(p.kb) ?? 0) + 1);
  for (const [kb, n] of fresh)
    if (perKbCount(kb) + n > LIMITS.perKb) throw new GlossaryInputError(`${kbName(kb)}の表は${LIMITS.perKb}語(案を含む)までです`);
  const now = nowIso();
  const proposed: ProposeResult["proposed"] = [];
  const db = getDb();
  db.transaction((tx) => {
    for (const p of plan) {
      const c = p.clean;
      if (p.own) {
        tx.run(sql`UPDATE glossary_terms SET term = ${c.term}, means = ${c.means}, not_means = ${c.notMeans}, example = ${c.example},
          former = ${formerJson(c.former)}, reason = ${p.reason}, proposed_at = ${now}, updated_at = ${now}, updated_by = ${actor}
          WHERE id = ${p.own.id}`);
        proposed.push({ id: p.own.id, kb: p.kb, term: c.term, kind: p.target ? "change" : "new", updated: true });
      } else {
        const r = tx.run(sql`INSERT INTO glossary_terms (kb, term, means, not_means, example, former, status, replaces_id, reason,
          proposed_by, proposed_at, updated_at, updated_by)
          VALUES (${p.kb}, ${c.term}, ${c.means}, ${c.notMeans}, ${c.example}, ${formerJson(c.former)}, 'draft', ${p.target?.id ?? null},
          ${p.reason}, ${actor}, ${now}, ${now}, ${actor})`);
        proposed.push({ id: Number(r.lastInsertRowid), kb: p.kb, term: c.term, kind: p.target ? "change" : "new", updated: false });
      }
    }
  });
  return { proposed, skipped };
}

/** AI が自分の案を取り下げる(承認前だけ) */
export function withdrawDrafts(ids: unknown, actor: Actor): number {
  if (!Array.isArray(ids) || !ids.length) throw new GlossaryInputError("取り下げる案の id を配列で渡してください");
  const list = ids.map((x) => Number(x));
  for (const id of list) {
    const t = Number.isInteger(id) ? getTerm(id) : null;
    if (!t || t.status !== "draft" || t.proposedBy !== actor) throw new GlossaryInputError(`取り下げられるのは、自分が出した承認前の案だけです(id ${id})`);
  }
  getDb().transaction((tx) => {
    for (const id of list) tx.run(sql`DELETE FROM glossary_terms WHERE id = ${id}`);
  });
  return list.length;
}

// --- 人間の操作 ----------------------------------------------------------------

function assertFree(kb: string, term: string, exceptId: number | null) {
  const hit = approvedByName(kb, term);
  if (hit && hit.id !== exceptId) throw new GlossaryInputError(`「${term}」は、${kbName(kb)}の表にもうあります`);
}

/** 人間が言葉を直接足す(承認済みとして入る) */
export function addTerm(input: TermInput & { kb?: unknown }, actor: Actor): GlossaryTerm {
  const kb = resolveKbForHuman(input.kb);
  const c = cleanTerm(input);
  assertFree(kb, c.term, null);
  if (perKbCount(kb) >= LIMITS.perKb) throw new GlossaryInputError(`${kbName(kb)}の表は${LIMITS.perKb}語(案を含む)までです`);
  const now = nowIso();
  const r = getDb().run(sql`INSERT INTO glossary_terms (kb, term, means, not_means, example, former, status, approved_by, approved_at, updated_at, updated_by)
    VALUES (${kb}, ${c.term}, ${c.means}, ${c.notMeans}, ${c.example}, ${formerJson(c.former)}, 'approved', ${actor}, ${now}, ${now}, ${actor})`);
  return getTerm(Number(r.lastInsertRowid))!;
}

/** 人間が言葉(承認済みでも案でも)を直す。送られた欄だけを変える。表も移せる */
export function updateTerm(id: number, input: TermInput & { kb?: unknown }, actor: Actor): GlossaryTerm {
  const cur = getTerm(id);
  if (!cur) throw new GlossaryInputError("その言葉は表にありません");
  const patch = cleanPatch(input);
  const kb = input.kb !== undefined ? resolveKbForHuman(input.kb) : cur.kb;
  const next = { ...cur, ...patch, kb };
  if (next.former.includes(next.term)) next.former = next.former.filter((f) => f !== next.term);
  if (cur.status === "approved") assertFree(next.kb, next.term, cur.id);
  const now = nowIso();
  getDb().run(sql`UPDATE glossary_terms SET kb = ${next.kb}, term = ${next.term}, means = ${next.means}, not_means = ${next.notMeans},
    example = ${next.example}, former = ${formerJson(next.former)}, updated_at = ${now}, updated_by = ${actor} WHERE id = ${id}`);
  return getTerm(id)!;
}

/** 案の直す先(承認済みの言葉)。直す先が消えていれば、同じ表の同じ言葉。どちらも無ければ null(新しい言葉の案) */
export function draftTarget(d: GlossaryTerm): GlossaryTerm | null {
  if (d.replacesId) {
    const t = getTerm(d.replacesId);
    if (t && t.status === "approved") return t;
  }
  return approvedByName(d.kb, d.term);
}

/**
 * 人間が案を承認する。直してから承認する時は、直す欄を一緒に渡す。
 * 直す案は、直す先の言葉を案の中身で書き換え(id は直す先のまま)、案を消す。新しい言葉の案は、そのまま承認済みにする
 */
export function approveDraft(id: number, input: TermInput & { kb?: unknown }, actor: Actor): GlossaryTerm {
  const d = getTerm(id);
  if (!d || d.status !== "draft") throw new GlossaryInputError("その案はありません(もう承認したか、取り下げた物です)");
  const patch = cleanPatch(input);
  const kb = input.kb !== undefined ? resolveKbForHuman(input.kb) : d.kb;
  const next = { ...d, ...patch, kb };
  if (next.former.includes(next.term)) next.former = next.former.filter((f) => f !== next.term);
  const target = draftTarget(d);
  const now = nowIso();
  const db = getDb();
  if (target) {
    assertFree(next.kb, next.term, target.id);
    db.transaction((tx) => {
      tx.run(sql`UPDATE glossary_terms SET kb = ${next.kb}, term = ${next.term}, means = ${next.means}, not_means = ${next.notMeans},
        example = ${next.example}, former = ${formerJson(next.former)}, approved_by = ${actor}, approved_at = ${now},
        updated_at = ${now}, updated_by = ${actor} WHERE id = ${target.id}`);
      tx.run(sql`DELETE FROM glossary_terms WHERE id = ${id}`);
    });
    return getTerm(target.id)!;
  }
  assertFree(next.kb, next.term, null);
  db.run(sql`UPDATE glossary_terms SET kb = ${next.kb}, term = ${next.term}, means = ${next.means}, not_means = ${next.notMeans},
    example = ${next.example}, former = ${formerJson(next.former)}, status = 'approved', replaces_id = NULL,
    approved_by = ${actor}, approved_at = ${now}, updated_at = ${now}, updated_by = ${actor} WHERE id = ${id}`);
  return getTerm(id)!;
}

/** 消す(承認済みの言葉も、案も)。消した行を返し、取り消し(restoreTerms)に渡す */
export function deleteTerms(ids: unknown): GlossaryTerm[] {
  if (!Array.isArray(ids) || !ids.length) throw new GlossaryInputError("消す言葉を選んでください");
  const rows = ids.map((x) => getTerm(Number(x)));
  if (rows.some((r) => !r)) throw new GlossaryInputError("表に無い言葉が含まれています");
  getDb().transaction((tx) => {
    for (const r of rows) tx.run(sql`DELETE FROM glossary_terms WHERE id = ${r!.id}`);
  });
  return rows as GlossaryTerm[];
}

/** 消した言葉を戻す(取り消し)。その間に同じ表へ同じ言葉が足されていれば、その言葉は戻さない */
export function restoreTerms(raw: unknown): number {
  if (!Array.isArray(raw) || !raw.length) throw new GlossaryInputError("戻す言葉がありません");
  const rows = (raw as Record<string, unknown>[]).map((r) => {
    if (!Number.isInteger(r?.id) || typeof r?.kb !== "string" || typeof r?.updatedAt !== "string" || typeof r?.updatedBy !== "string")
      throw new GlossaryInputError("戻す言葉の形が違います");
    const c = cleanTerm(r as TermInput);
    const status = r.status === "draft" ? "draft" : "approved";
    const str = (v: unknown) => (typeof v === "string" && v ? v : null);
    return {
      id: r.id as number,
      kb: r.kb as string,
      ...c,
      status,
      replacesId: Number.isInteger(r.replacesId) ? (r.replacesId as number) : null,
      reason: cleanReason(r.reason),
      proposedBy: str(r.proposedBy),
      proposedAt: str(r.proposedAt),
      approvedBy: str(r.approvedBy),
      approvedAt: str(r.approvedAt),
      updatedAt: r.updatedAt as string,
      updatedBy: r.updatedBy as string,
    };
  });
  let n = 0;
  getDb().transaction((tx) => {
    for (const r of rows) {
      if (tx.get(sql`SELECT id FROM glossary_terms WHERE id = ${r.id}`)) continue;
      if (r.status === "approved" && tx.get(sql`SELECT id FROM glossary_terms WHERE kb = ${r.kb} AND term = ${r.term} AND status = 'approved'`)) continue;
      tx.run(sql`INSERT INTO glossary_terms (id, kb, term, means, not_means, example, former, status, replaces_id, reason,
        proposed_by, proposed_at, approved_by, approved_at, updated_at, updated_by)
        VALUES (${r.id}, ${r.kb}, ${r.term}, ${r.means}, ${r.notMeans}, ${r.example}, ${formerJson(r.former)}, ${r.status}, ${r.replacesId},
        ${r.reason}, ${r.proposedBy}, ${r.proposedAt}, ${r.approvedBy}, ${r.approvedAt}, ${r.updatedAt}, ${r.updatedBy})`);
      n++;
    }
  });
  return n;
}

/** 画面に出す一覧。案には、直す先の今の言葉を添える(並べて比べる) */
export function glossaryView(): {
  kbs: KbSummary[];
  terms: GlossaryTerm[];
  drafts: (GlossaryTerm & { current: GlossaryTerm | null; proposerName: string | null })[];
} {
  const all = listTerms();
  const aliases = getAiAliases();
  return {
    kbs: listKbs(),
    terms: all.filter((t) => t.status === "approved"),
    drafts: all
      .filter((t) => t.status === "draft")
      .map((d) => {
        const by = d.proposedBy ? kbOfActor(d.proposedBy) : null;
        return { ...d, current: draftTarget(d), proposerName: by ? kbName(by, aliases) : null };
      }),
  };
}
