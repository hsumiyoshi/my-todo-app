/**
 * 秘書の育ちの記録(#1371)。人間は「成長してるって実感できるようにして」と書いた。
 *
 * - 週(日本時間の月曜0時〜)ごとに、次の4つを数える。数はアプリが数え、Claude API は使わない
 *   1. 覚えた決まり: あなたの言葉(人間が自分で言った事)と、秘書が出して人間が採った決まり
 *   2. 合った割合: 秘書が人間の代わりに決めた物のうち、人間が「合っている」とした割合。前の週との差も出す
 *   3. 任された種類: その週の終わり(今週は今)に、人間が任せていた種類の数
 *   4. 今週わかった事: 表を見直す回が書いた1〜3行(lib/clone/run.ts の cleanLearned)
 * - 合った割合が上がった週と、新しく任された種類は、窓に1行を出す(postGrowthLines)。通知は送らない
 */
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { getAiAliases } from "../aliases";
import { aiDisplayName } from "../aiName";
import { CHIEF_KIND_LABEL, type ChiefKind } from "../chief/cards";
import { humanSourcesSql } from "./store";

/** 育ちの記録に出す週の数(今週を入れて) */
export const GROWTH_WEEKS = 6;
/** 合った割合が上がったと窓に出すのに要る、2つの週それぞれの数(少ない週の上下は出さない) */
export const GROWTH_MIN_JUDGED = 3;
/** 新しく任された種類を窓に出すのは、任せてからこの時間の内だけ(作った時に、前に任せた物を並べない) */
export const GROWTH_KIND_FRESH_MS = 7 * 86_400_000;

const DAY_MS = 86_400_000;
const JST_MS = 9 * 3_600_000;

/** その時刻を含む週(日本時間の月曜0時から)の始まり */
export function weekStart(now: Date): Date {
  const local = new Date(now.getTime() + JST_MS);
  const back = (local.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() - back) - JST_MS);
}

/** 「12/7〜12/13」(日本時間) */
export function weekLabel(from: Date): string {
  const a = new Date(from.getTime() + JST_MS);
  const b = new Date(from.getTime() + JST_MS + 6 * DAY_MS);
  return `${a.getUTCMonth() + 1}/${a.getUTCDate()}〜${b.getUTCMonth() + 1}/${b.getUTCDate()}`;
}

/** 合った・合わなかった数 */
export interface Tally {
  hit: number;
  total: number;
}

/** 合った割合の元。どれも、秘書が人間の代わりに決めた物と、人間の答え */
export interface AgreeParts {
  /** 判断の札:「そのとおり」が合った、「違う」が合わなかった */
  judgment: Tally;
  /** 下書き(AI の質問と報告への答え): そのまま送ったが合った、直した・ほかの答えが合わなかった */
  drafts: Tally;
  /** 振り分けと順番の札: そのまま当てた・任されて当てたが合った、変えて当てた・「違う」が合わなかった */
  cards: Tally;
  /** 任された質問への答え:「違う」を押されていない物が合った */
  answers: Tally;
}

export interface GrowthWeek {
  /** 週の始まりと終わり(ISO。終わりは含まない) */
  from: string;
  to: string;
  label: string;
  /** 今週か */
  current: boolean;
  /** 覚えた決まり。human = あなたの言葉、adopted = 秘書が出して人間が採った物 */
  rules: { human: number; adopted: number };
  agree: AgreeParts & Tally & { rate: number | null };
  /** 前の週からの差(ポイント)。どちらかの週に数が無ければ null */
  delta: number | null;
  /** 週の終わり(今週は今)に任されていた種類の数 */
  entrusted: number;
  /** 今週わかった事(その週の、いちばん新しい表を見直す回の物) */
  learned: string[];
}

const n = (q: ReturnType<typeof sql>) => getDb().get<{ n: number }>(q)?.n ?? 0;
const tally = (rows: { ok: number }[]): Tally => ({ hit: rows.filter((r) => r.ok === 1).length, total: rows.length });

/** from から to(含まない)までの、合った・合わなかった数 */
export function agreeParts(from: string, to: string): AgreeParts {
  const db = getDb();
  const judgment = tally(
    db.all<{ ok: number }>(
      sql`SELECT CASE WHEN json_extract(changes, '$.verdict') = 'agreed' THEN 1 ELSE 0 END AS ok FROM chat_proposals
        WHERE kind = 'judgment' AND applied_at >= ${from} AND applied_at < ${to} AND json_valid(changes) AND json_extract(changes, '$.verdict') IN ('agreed', 'differed')`
    )
  );
  const drafts = tally(
    db.all<{ ok: number }>(
      sql`SELECT CASE WHEN status = 'used' THEN 1 ELSE 0 END AS ok FROM clone_drafts
        WHERE status IN ('used', 'edited', 'other') AND resolved_at >= ${from} AND resolved_at < ${to}`
    )
  );
  const cards = tally(
    db.all<{ ok: number }>(
      sql`SELECT CASE WHEN json_extract(changes, '$.outcome') IN ('used', 'direct') THEN 1 ELSE 0 END AS ok FROM chat_proposals
        WHERE kind IN ('route', 'order') AND applied_at >= ${from} AND applied_at < ${to} AND json_valid(changes)
          AND json_extract(changes, '$.outcome') IN ('used', 'direct', 'edited', 'differed', 'wrong')`
    )
  );
  const answers = tally(db.all<{ ok: number }>(sql`SELECT CASE WHEN wrong_at IS NULL THEN 1 ELSE 0 END AS ok FROM clone_answers WHERE at >= ${from} AND at < ${to}`));
  return { judgment, drafts, cards, answers };
}

/** 合った割合(0〜1)。数が無ければ null */
export function agreeRate(p: AgreeParts): Tally & { rate: number | null } {
  const hit = p.judgment.hit + p.drafts.hit + p.cards.hit + p.answers.hit;
  const total = p.judgment.total + p.drafts.total + p.cards.total + p.answers.total;
  return { hit, total, rate: total === 0 ? null : hit / total };
}

/** 週の終わり(at)に任されていた種類の数。任せ直した種類は、いちばん新しい任せた時刻で見る */
export function entrustedAt(at: string): number {
  return n(
    sql`SELECT count(*) AS n FROM clone_kinds WHERE enabled_at IS NOT NULL AND enabled_at < ${at}
      AND (enabled = 1 OR (disabled_at IS NOT NULL AND disabled_at >= ${at}))`
  );
}

/** from から to までに覚えた決まり(今も採っている物)。採った時刻(updated_at)で数える */
export function rulesLearned(from: string, to: string): { human: number; adopted: number } {
  return {
    human: n(
      sql`SELECT count(*) AS n FROM clone_notes WHERE status = 'adopted' AND source IN (${humanSourcesSql()}) AND updated_at >= ${from} AND updated_at < ${to}`
    ),
    adopted: n(sql`SELECT count(*) AS n FROM clone_notes WHERE status = 'adopted' AND source = 'clone' AND updated_at >= ${from} AND updated_at < ${to}`),
  };
}

/** その週の、いちばん新しい表を見直す回が書いた「今週わかった事」 */
export function learnedOf(from: string, to: string): string[] {
  const r = getDb().get<{ learned: string | null }>(
    sql`SELECT learned FROM clone_runs WHERE kind = 'wants' AND status = 'ok' AND learned IS NOT NULL AND started_at >= ${from} AND started_at < ${to}
      ORDER BY started_at DESC, id DESC LIMIT 1`
  );
  try {
    const v = r?.learned ? JSON.parse(r.learned) : [];
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

/** 1つの週の数。to が今より先なら、任された数は今で数える */
export function growthWeek(from: Date, now = new Date()): GrowthWeek {
  const to = new Date(from.getTime() + 7 * DAY_MS);
  const [f, t] = [from.toISOString(), to.toISOString()];
  const current = now.getTime() < to.getTime();
  const parts = agreeParts(f, t);
  return {
    from: f,
    to: t,
    label: weekLabel(from),
    current,
    rules: rulesLearned(f, t),
    agree: { ...parts, ...agreeRate(parts) },
    delta: null,
    entrusted: entrustedAt(current ? now.toISOString() : t),
    learned: learnedOf(f, t),
  };
}

/** 週に何かあったか(数が全部0で、今週わかった事も無ければ、何も無い) */
const empty = (w: GrowthWeek) => w.rules.human + w.rules.adopted + w.agree.total + w.learned.length === 0 && w.entrusted === 0;

/** 差(ポイント)。どちらかが null なら null */
export const pointDiff = (a: number | null, b: number | null): number | null => (a === null || b === null ? null : Math.round(a * 100) - Math.round(b * 100));

/**
 * 育ちの記録。新しい週から GROWTH_WEEKS 週。古い方の、何も無い週は出さない(今週はいつも出す)。
 * 差は、1つ前の週と比べる(出さない古い週とも比べる)
 */
export function growthWeeks(now = new Date(), weeks = GROWTH_WEEKS): GrowthWeek[] {
  const start = weekStart(now);
  const all: GrowthWeek[] = [];
  for (let i = 0; i <= weeks; i++) all.push(growthWeek(new Date(start.getTime() - i * 7 * DAY_MS), now));
  for (let i = 0; i < weeks; i++) all[i].delta = pointDiff(all[i].agree.rate, all[i + 1].agree.rate);
  const shown = all.slice(0, weeks);
  while (shown.length > 1 && empty(shown[shown.length - 1])) shown.pop();
  return shown;
}

// ---- 窓に出す1行 ----

/** 任せた種類の名前。「事業AIの質問」「振り分け」 */
export function kindLabel(kind: string, aliases: Record<string, string> = getAiAliases()): string {
  if (kind.startsWith("chief|")) return CHIEF_KIND_LABEL[kind.slice(6) as ChiefKind] ?? kind;
  const [ai, target] = kind.split("|");
  return `${aiDisplayName(ai.replace(/^ai:/, ""), aliases)}の${target === "report" ? "報告" : "質問"}`;
}

/** 窓に出す1行の、まだ出していない物。key で二度出さない */
export function growthCandidates(now = new Date()): { key: string; text: string }[] {
  const out: { key: string; text: string }[] = [];
  // 合った割合: 先週と、その前の週を比べる(週が終わってから出す。今週は数が動くので出さない)
  const last = growthWeek(new Date(weekStart(now).getTime() - 7 * DAY_MS), now);
  const before = growthWeek(new Date(weekStart(now).getTime() - 14 * DAY_MS), now);
  const up = pointDiff(last.agree.rate, before.agree.rate);
  if (last.agree.total >= GROWTH_MIN_JUDGED && before.agree.total >= GROWTH_MIN_JUDGED && up !== null && up > 0) {
    const pct = (r: number | null) => `${Math.round((r ?? 0) * 100)}%`;
    out.push({
      key: `rate:${last.from.slice(0, 10)}`,
      text: `${last.label}の週は、あなたと答えが合った割合が ${pct(last.agree.rate)} でした(前の週 ${pct(before.agree.rate)}。${up}ポイント上がりました)`,
    });
  }
  // 新しく任された種類(任せてから7日の内だけ)
  const fresh = new Date(now.getTime() - GROWTH_KIND_FRESH_MS).toISOString();
  const kinds = getDb().all<{ kind: string; enabled_at: string }>(
    sql`SELECT kind, enabled_at FROM clone_kinds WHERE enabled = 1 AND enabled_at IS NOT NULL AND enabled_at >= ${fresh} ORDER BY enabled_at, kind`
  );
  if (kinds.length) {
    const aliases = getAiAliases();
    const total = entrustedAt(new Date(now.getTime() + 1).toISOString());
    for (const k of kinds) out.push({ key: `kind:${k.kind}:${k.enabled_at}`, text: `「${kindLabel(k.kind, aliases)}」を任されました。任された種類は、今 ${total}つです` });
  }
  return out;
}

/**
 * 育ちの1行を、窓の話に出す(まだ出していない物だけ)。開いている話に置き、無ければ新しい話を作る。通知は送らない。
 * 呼ぶ所: 窓を開いた時(GET /api/chat)・種類を任せた時(POST /api/clone/kinds・/api/chief/kinds)・毎時の仕事。出した数を返す
 */
export function postGrowthLines(now = new Date()): number {
  const db = getDb();
  const want = growthCandidates(now);
  if (want.length === 0) return 0;
  return db.transaction(() => {
    let posted = 0;
    const at = now.toISOString();
    for (const c of want) {
      if (db.get(sql`SELECT 1 AS n FROM clone_growth_lines WHERE key = ${c.key}`)) continue;
      const open = db.get<{ id: number }>(sql`SELECT id FROM chat_conversations WHERE closed_at IS NULL ORDER BY id DESC LIMIT 1`);
      const convId = open?.id ?? db.get<{ id: number }>(sql`INSERT INTO chat_conversations (started_at, last_at) VALUES (${at}, ${at}) RETURNING id`)!.id;
      db.run(sql`INSERT INTO clone_growth_lines (key, text, conversation_id, created_at) VALUES (${c.key}, ${c.text}, ${convId}, ${at})`);
      posted++;
    }
    return posted;
  });
}
