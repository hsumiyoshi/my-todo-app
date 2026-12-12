/**
 * 秘書(#1371)の、窓と窓の外の知り合わせ。受付・秘書長・クローンを1人にまとめたので、どちらも相手のした事を知る。
 *
 * - 窓で話す時(lib/chat/turn.ts): 前に話してから、窓の外でした事を【アプリ】の文で短く伝える(backgroundDigest)。
 *   下書き・任された質問への答え・人間への質問と答え・今の詰まりへの提案・つつき・表と決まりの案・育ちの1行
 * - 窓の外の回(lib/clone/run.ts・lib/chief/propose.ts): この7日に、窓で人間が決めた事を渡す(chatDecisions)。
 *   覚えた事・判断の札の答え・振り分けと順番の札がどうなったか。決めた事だけで、話の文は渡さない
 */
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { nowLabel } from "../chat/time";
import { assigneeLabel, judgmentState, orderState, priorityText, routeState } from "../chat/store";

/** 前の話を覚えていない時(初めて話す時)に、窓の外でした事を数える長さ(ミリ秒) */
export const DIGEST_DEFAULT_MS = 24 * 3_600_000;
/** 窓の外でした事を数える、いちばん長い間(ミリ秒)。長く空いても、文を長くしない */
export const DIGEST_MAX_MS = 7 * 86_400_000;
/** 番号を添える物の数(任された答え・つつき) */
export const DIGEST_REFS = 3;
/** 窓の外の回に渡す、窓で決めた事の新しさ(日)と数 */
export const DECISION_DAYS = 7;
export const DECISIONS_READ = 15;

const clip = (s: string, n: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};
const count = (q: ReturnType<typeof sql>) => getDb().get<{ n: number }>(q)?.n ?? 0;

/** 人間が前に窓で話した時刻(書いた発言。道具の結果は数えない)。まだ話していなければ null */
export function lastTalkAt(): string | null {
  return getDb().get<{ at: string | null }>(sql`SELECT max(created_at) AS at FROM chat_messages WHERE role = 'user' AND text IS NOT NULL`)?.at ?? null;
}

/** 窓の外でした事を数え始める時刻。前に話した時刻から(初めては24時間前から)。7日より前には戻らない */
export function digestFrom(since: string | null, now: Date): string {
  const floor = now.getTime() - DIGEST_MAX_MS;
  const at = since ? Date.parse(since) : now.getTime() - DIGEST_DEFAULT_MS;
  return new Date(Math.max(floor, Number.isFinite(at) ? at : floor)).toISOString();
}

/**
 * 窓で話す時に【アプリ】の文で渡す、窓の外でした事。何も無ければ空(文を足さない)。
 * 数と番号だけを書き、質問の文や下書きの中身は写さない(要る時は、秘書が道具で読む)
 */
export function backgroundDigest(since: string | null, now = new Date()): string[] {
  const from = digestFrom(since, now);
  const db = getDb();
  const lines: string[] = [];
  const dq = count(sql`SELECT count(*) AS n FROM clone_drafts WHERE target_kind = 'question' AND created_at >= ${from}`);
  const dr = count(sql`SELECT count(*) AS n FROM clone_drafts WHERE target_kind = 'report' AND created_at >= ${from}`);
  if (dq + dr > 0) lines.push(`- AI の質問と報告への答えの下書き: ${dq + dr}件(質問 ${dq}・報告 ${dr})`);
  const answers = db.all<{ seq: number | null; option: string }>(
    sql`SELECT t.seq, a.option FROM clone_answers a LEFT JOIN tasks t ON t.id = a.task_id WHERE a.at >= ${from} ORDER BY a.at DESC, a.id DESC`
  );
  if (answers.length > 0) {
    const refs = answers.slice(0, DIGEST_REFS).map((a) => `#${a.seq ?? "?"}「${clip(a.option, 20)}」`);
    lines.push(`- 任された質問に答えた: ${answers.length}件(${refs.join("・")}${answers.length > DIGEST_REFS ? "ほか" : ""})`);
  }
  const asked = count(sql`SELECT count(*) AS n FROM clone_asks WHERE created_at >= ${from}`);
  const answered = count(sql`SELECT count(*) AS n FROM clone_asks WHERE status = 'answered' AND answered_at >= ${from}`);
  const open = count(sql`SELECT count(*) AS n FROM clone_asks WHERE status = 'open'`);
  if (asked + answered > 0) lines.push(`- 人間への質問: 作った ${asked}件・答えてもらった ${answered}件・まだ答えの無い物 ${open}件(答えは get_mind の「あなたの言葉」)`);
  const proposals = count(sql`SELECT count(*) AS n FROM chat_proposals WHERE kind = 'judgment' AND message_id = 0 AND created_at >= ${from}`);
  if (proposals > 0) lines.push(`- 今の詰まりへの判断の札: ${proposals}枚(窓に出した)`);
  const nudges = db.all<{ seq: number | null; owner: string }>(
    sql`SELECT t.seq, n.owner FROM chief_nudges n LEFT JOIN tasks t ON t.id = n.task_id WHERE n.at >= ${from} ORDER BY n.at DESC, n.id DESC`
  );
  if (nudges.length > 0) {
    const refs = nudges.slice(0, DIGEST_REFS).map((n) => `#${n.seq ?? "?"}${n.owner === "ai" ? "(AI にコメント)" : "(人間の画面に1行)"}`);
    lines.push(`- 今の詰まりをつついた: ${nudges.length}回(${refs.join("・")}${nudges.length > DIGEST_REFS ? "ほか" : ""})`);
  }
  const wants = count(sql`SELECT count(*) AS n FROM clone_wants WHERE created_by = 'clone' AND created_at >= ${from}`);
  const notes = count(sql`SELECT count(*) AS n FROM clone_notes WHERE source = 'clone' AND created_at >= ${from}`);
  if (wants + notes > 0) lines.push(`- やりたい事の表の案 ${wants}件・自分の決まりの案 ${notes}件(秘書の画面で人間が決める)`);
  const growth = db.all<{ text: string }>(sql`SELECT text FROM clone_growth_lines WHERE created_at >= ${from} ORDER BY created_at, id`);
  for (const g of growth) lines.push(`- 窓に出した育ちの1行: ${g.text}`);
  if (lines.length === 0) return [];
  return [`窓の外でした事(${nowLabel(new Date(from))} から):`, ...lines];
}

type DecisionRow = { id: number; kind: string; title: string; description: string | null; changes: string | null; applied_at: string };

const OUTCOME: Record<string, string> = {
  used: "人間がそのまま当てた",
  edited: "人間が変えて当てた",
  differed: "人間が「違う」と答えた(当てていない)",
  direct: "任されていて、秘書が当てた",
  wrong: "秘書が当てた後、人間が「違う」と言った",
};

/** 判断・振り分け・順番の札1枚が、どうなったか(1行) */
function decisionLine(p: DecisionRow): string | null {
  if (p.kind === "judgment") {
    const st = judgmentState(p.changes);
    if (!st.verdict) return null;
    const head = `判断「${clip(p.title, 40)} → ${clip(p.description ?? "", 40)}」:`;
    if (st.verdict === "agreed") return `${head} そのとおり`;
    return `${head} 違う${st.answer ? `(本当は「${clip(st.answer, 80)}」)` : ""}`;
  }
  if (p.kind === "route") {
    const st = routeState(p.changes);
    if (!st.outcome) return null;
    const to = st.outcome === "edited" && st.applied ? assigneeLabel(st.applied.to) : assigneeLabel(st.to);
    return `振り分け #${st.seq} → ${to}: ${OUTCOME[st.outcome] ?? st.outcome}${st.answer ? `(本当は「${clip(st.answer, 80)}」)` : ""}`;
  }
  if (p.kind === "order") {
    const st = orderState(p.changes);
    if (!st.outcome) return null;
    const rows = st.items.map((i) => `#${i.seq} ${priorityText(i.from)}→${priorityText(i.to)}`).join("・");
    return `順番 ${clip(rows, 80)}: ${OUTCOME[st.outcome] ?? st.outcome}${st.answer ? `(本当は「${clip(st.answer, 80)}」)` : ""}`;
  }
  return null;
}

/**
 * 窓の外の回に渡す、この7日に窓で人間が決めた事(新しい順に15件まで)。
 * 覚える札で覚えた事・判断の札の答え・振り分けと順番の札がどうなったか。話の文(人間と秘書の発言)は入れない
 */
export function chatDecisions(now = new Date()): string[] {
  const db = getDb();
  const since = new Date(now.getTime() - DECISION_DAYS * 86_400_000).toISOString();
  const out: { at: string; line: string }[] = [];
  const notes = db.all<{ text: string; created_at: string }>(
    sql`SELECT text, created_at FROM clone_notes WHERE source = 'chat' AND status = 'adopted' AND created_at >= ${since} ORDER BY created_at DESC, id DESC LIMIT ${DECISIONS_READ}`
  );
  for (const n of notes) out.push({ at: n.created_at, line: `覚えた: 「${clip(n.text, 120)}」` });
  const cards = db.all<DecisionRow>(
    sql`SELECT id, kind, title, description, changes, applied_at FROM chat_proposals
      WHERE kind IN ('judgment', 'route', 'order') AND applied_at IS NOT NULL AND applied_at >= ${since}
      ORDER BY applied_at DESC, id DESC LIMIT ${DECISIONS_READ}`
  );
  for (const c of cards) {
    const line = decisionLine(c);
    if (line) out.push({ at: c.applied_at, line });
  }
  out.sort((a, b) => b.at.localeCompare(a.at));
  return out.slice(0, DECISIONS_READ).map((d) => `${nowLabel(new Date(d.at)).slice(5, 10)} ${d.line}`);
}

/** 窓の外の回の最初の発言に足す節。決めた事が無ければ「(ありません)」 */
export function decisionsSection(now = new Date()): string {
  const lines = chatDecisions(now);
  return [
    `## 窓で人間が決めた事(この${DECISION_DAYS}日。新しい順に${lines.length}件。決めた事だけで、話の文は入れていない)`,
    lines.length ? lines.map((l) => `- ${l}`).join("\n") : "(ありません)",
  ].join("\n");
}
