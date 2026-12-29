/**
 * クローン(#1261)の段2・段3の置き場。AI の質問と報告への、答えの下書き・任せる種類・クローンが答えた物。
 *
 * 人間が決めた事(質問607「おすすめの形で作る」):
 * - 段2: AI の質問か報告が来てから1時間の内に、クローンが答えの下書きを付ける。人間は「この答えで送る」か、直して送る
 * - 種類(聞いた AI × 質問か報告)ごとに、下書きがそのまま使われたかを数える
 * - 段3: 質問だけ。人間が任せた種類の質問に、クローンが答える。報告の「完了にする」「取り下げる」は人間のまま(#268)
 * - 種類は人間が1つずつ入れる。直近10件のうち9件がそのままなら、クローンの画面で「任せますか」と聞く。自分では入れない
 * - クローンの答えは、人間の答えと分けて残し、クローンの画面に並べる。取り消さない(直す時は、人間がタスクにコメントを書く)
 *
 * 下書きの結果(そのまま・直した・ほか・クローンが答えた)は lib/clone/outcome.ts が決める。答えの守りは lib/clone/guard.ts
 */
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { addComment, listUnreviewed, ValidationError } from "../tasks";
import { answerQuestionAsClone, listOpenQuestions } from "../questions";
import { aiFamilyRoot, getAiAliases } from "../aliases";
import { aiDisplayName } from "../aiName";
import { waitingItems } from "../waitOn";
import { asideItems } from "../aside";
import { dropPendingPush } from "../pushQueue";
import { recordCloneAnswer } from "../aiChangeLog";
import { hasMoney, oneLine } from "./store";
import { cloneAnswerRefusal } from "./guard";
import { latestDecisions } from "../reportReply";
import { parseSuggestion, pickWords, replyInWords, shortReply, withExtras, type Decision, type ExtraOption } from "../reportDecisions";
import {
  kindEnabled,
  kindKey,
  REPORT_ACTIONS,
  type DraftStatus,
  type DraftTarget,
  type QuestionDraftBody,
  type ReportAction,
  type ReportDraftBody,
} from "./outcome";

/** 1回の回で下書きを作る数(古い順) */
export const DRAFTS_PER_RUN = 10;
/** 訳(場所だけ)の長さの上限(字) */
export const DRAFT_REASON_MAX = 120;
/** 選択肢の無い質問への答えの長さの上限(字) */
export const DRAFT_TEXT_MAX = 200;
/** 「続けて依頼する」の頼む文の長さの上限(字) */
export const REJECT_TEXT_MAX = 300;
/** 任せるかを聞く数え方: 直近 OFFER_WINDOW 件のうち OFFER_USED 件がそのまま */
export const OFFER_WINDOW = 10;
export const OFFER_USED = 9;
/** 画面の「クローンが答えた物」に出す数 */
export const ANSWERS_SHOWN = 30;

export interface DraftTargetItem {
  target: DraftTarget;
  /** 回の中の番号。質問は質問の番号、報告はタスクの番号(seq) */
  id: number;
  /** 下書きの表の target_id(質問の番号か、報告の時刻) */
  targetId: string;
  taskId: string;
  seq: number | null;
  title: string;
  /** 聞いた・報告した AI(そのまま)と、種類に使う名前(作業用の子は受付の親) */
  asker: string;
  ai: string;
  /** 質問の文か、報告の文 */
  text: string;
  options: string[];
  /** 質問した AI の案(#1338)。勧める選択肢の文と、なぜ勧めるかの1行。報告と、案の無い質問は付かない */
  aiPick?: string | null;
  aiPickReason?: string | null;
  /** 報告に付いた「決める事」と選択肢(#1625)。無い報告と、質問は付かない */
  decisions?: Decision[];
  /** 来た時刻(質問を出した・報告した) */
  at: string;
}

export interface Draft {
  id: number;
  target: DraftTarget;
  targetId: string;
  taskId: string;
  ai: string;
  body: QuestionDraftBody | ReportDraftBody;
  reason: string;
  status: DraftStatus;
  humanChoice: string | null;
  held: string | null;
  runId: number | null;
  createdAt: string;
  resolvedAt: string | null;
}

/** 画面に出す下書き(質問のカード・報告のカード) */
export interface DraftView {
  id: number;
  kind: DraftTarget;
  /** 質問: 送る文。選択肢を選んだ時は選択肢の文 */
  answer?: string;
  /** 質問: 選んだ選択肢の番号(1から。選択肢の無い質問は null) */
  option?: number | null;
  /** 報告: 選び方と、続けて依頼する時の頼む文 */
  action?: ReportAction;
  rejectText?: string | null;
  /** 報告の「決める事」への選び方と、秘書が足した選択肢(#1625) */
  picks?: number[];
  extras?: ExtraOption[];
  reason: string;
  /** クローンが自分では答えなかった訳(任せた種類の質問で、守りが断った時など) */
  held: string | null;
  createdAt: string;
}

type DraftRow = {
  id: number;
  target_kind: string;
  target_id: string;
  task_id: string;
  ai: string;
  draft: string;
  reason: string;
  status: string;
  human_choice: string | null;
  held: string | null;
  run_id: number | null;
  created_at: string;
  resolved_at: string | null;
};

function toDraft(r: DraftRow): Draft {
  let body: Record<string, unknown> = {};
  try {
    const v = JSON.parse(r.draft);
    if (v && typeof v === "object") body = v as Record<string, unknown>;
  } catch {
    body = {};
  }
  const target = r.target_kind as DraftTarget;
  return {
    id: r.id,
    target,
    targetId: r.target_id,
    taskId: r.task_id,
    ai: r.ai,
    body:
      target === "question"
        ? { answer: String(body.answer ?? ""), option: typeof body.option === "number" ? body.option : null }
        : {
            action: body.action as ReportAction,
            rejectText: typeof body.rejectText === "string" ? body.rejectText : null,
            ...(Array.isArray(body.picks)
              ? { picks: body.picks as number[], extras: Array.isArray(body.extras) ? (body.extras as ExtraOption[]) : [], words: String(body.words ?? "") }
              : {}),
          },
    reason: r.reason,
    status: r.status as DraftStatus,
    humanChoice: r.human_choice,
    held: r.held,
    runId: r.run_id,
    createdAt: r.created_at,
    resolvedAt: r.resolved_at,
  };
}

export function draftView(d: Draft): DraftView {
  const base = { id: d.id, kind: d.target, reason: d.reason, held: d.held, createdAt: d.createdAt };
  if (d.target === "question") {
    const b = d.body as QuestionDraftBody;
    return { ...base, answer: b.answer, option: b.option };
  }
  const b = d.body as ReportDraftBody;
  return { ...base, action: b.action, rejectText: b.rejectText, ...(b.picks ? { picks: b.picks, extras: b.extras ?? [] } : {}) };
}

export function getDraft(id: number): Draft | null {
  const r = getDb().get<DraftRow>(sql`SELECT * FROM clone_drafts WHERE id = ${id}`);
  return r ? toDraft(r) : null;
}

/** その回で作った下書き */
export function draftsOfRun(runId: number): Draft[] {
  return getDb()
    .all<DraftRow>(sql`SELECT * FROM clone_drafts WHERE run_id = ${runId} ORDER BY id`)
    .map(toDraft);
}

// ---- 下書きを作る物 ----

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** タスクの最新の報告の文 */
function reportText(taskId: string): string {
  const r = getDb().get<{ detail: string | null }>(
    sql`SELECT detail FROM activity_log WHERE task_id = ${taskId} AND action = 'comment' AND json_valid(detail) AND json_extract(detail, '$.kind') = 'report'
      ORDER BY created_at DESC, id DESC LIMIT 1`
  );
  try {
    return String((JSON.parse(r?.detail ?? "{}") as { text?: unknown }).text ?? "");
  } catch {
    return "";
  }
}

/** 下書きを作った物(どの状態でも)。同じ物に2つ目は作らない */
function draftedKeys(): Set<string> {
  return new Set(
    getDb()
      .all<{ target_kind: string; task_id: string; target_id: string }>(sql`SELECT target_kind, task_id, target_id FROM clone_drafts`)
      .map((r) => `${r.target_kind}|${r.task_id}|${r.target_id}`)
  );
}

/**
 * まだ下書きの無い、AI の質問(未回答)と報告(人間が選ぶ前)。古い順に limit 件。
 * 人間の質問・人間の報告は無いが、AI の物だけに絞る(聞いた AI で種類を数えるため)。
 * 本人だけ(#1336)の質問には、下書きを作らない(人間が自分で決める質問を、クローンの案で寄せない)
 */
export function draftTargets(limit = DRAFTS_PER_RUN): DraftTargetItem[] {
  const drafted = draftedKeys();
  const out: DraftTargetItem[] = [];
  for (const q of listOpenQuestions()) {
    if (!q.askedBy.startsWith("ai:")) continue;
    if (q.humanOnly) continue;
    if (drafted.has(`question|${q.taskId}|${q.id}`)) continue;
    out.push({
      target: "question",
      id: q.id,
      targetId: String(q.id),
      taskId: q.taskId,
      seq: q.taskSeq ?? null,
      title: q.taskTitle ?? "",
      asker: q.askedBy,
      ai: aiFamilyRoot(q.askedBy),
      text: q.text,
      options: q.options,
      aiPick: q.aiPick,
      aiPickReason: q.aiPickReason,
      at: q.createdAt,
    });
  }
  for (const t of listUnreviewed()) {
    // 完了した後のやり取りへの答え(#1816)は、選ぶ事の無い会話なので、案を作らない
    if (!t.reportedAt || !t.reportedBy?.startsWith("ai:") || t.seq === null || t.talk) continue;
    if (drafted.has(`report|${t.id}|${t.reportedAt}`)) continue;
    out.push({
      target: "report",
      id: t.seq,
      targetId: t.reportedAt,
      taskId: t.id,
      seq: t.seq,
      title: t.title,
      asker: t.reportedBy,
      ai: aiFamilyRoot(t.reportedBy),
      text: "",
      options: [],
      at: t.reportedAt,
    });
  }
  out.sort((a, b) => a.at.localeCompare(b.at) || a.target.localeCompare(b.target) || a.id - b.id);
  const picked = out.slice(0, limit);
  for (const p of picked) {
    if (p.target !== "report") continue;
    p.text = reportText(p.taskId);
    const decisions = latestDecisions(p.taskId);
    if (decisions.length) p.decisions = decisions;
  }
  return picked;
}

/** その物が、まだ開いているか(質問は未回答で、タスクが終わっていない。報告は同じ報告のまま人間を待っている) */
function stillOpen(t: Pick<DraftTargetItem, "target" | "targetId" | "taskId">): boolean {
  const db = getDb();
  if (t.target === "question") {
    return !!db.get(
      sql`SELECT 1 AS n FROM questions q JOIN tasks t ON t.id = q.task_id
        WHERE q.id = ${Number(t.targetId)} AND q.answered_at IS NULL AND t.status NOT IN ('done', 'archived')`
    );
  }
  return !!db.get(sql`SELECT 1 AS n FROM tasks WHERE id = ${t.taskId} AND status = 'doing' AND reported_at = ${t.targetId}`);
}

export interface DraftsOutcome {
  added: Draft[];
  /** 形が決まりと違って外した数(この回の物でない・選択肢の番号・長さ・お金の額・選び方) */
  invalid: number;
  /** 同じ物に2つ目を出して外した数 */
  duplicate: number;
  /** 下書きを作る間に、ほかで閉じた物(人間が答えた・AI が取り下げた) */
  closed: number;
}

const present = (v: unknown) => v !== undefined && v !== null && !(typeof v === "string" && v.trim() === "");
const str = (v: unknown) => (typeof v === "string" ? oneLine(v) : "");

/** 1件の下書きの中身を確かめる。形が違えば null */
function bodyOf(t: DraftTargetItem, r: Record<string, unknown>): QuestionDraftBody | ReportDraftBody | null {
  if (t.target === "question") {
    if (present(r.action) || present(r.reject_text)) return null;
    if (t.options.length > 0) {
      const n = r.option;
      if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > t.options.length || present(r.text)) return null;
      return { answer: t.options[n - 1], option: n };
    }
    const text = str(r.text);
    if (present(r.option) || !text || text.length > DRAFT_TEXT_MAX || hasMoney(text)) return null;
    return { answer: text, option: null };
  }
  if (present(r.option) || present(r.text)) return null;
  // 決める事のある報告(#1625): 選択肢から選ぶ。番号は1から来る。足す選択肢は、決める事1つに1つまで
  if (present(r.picks) || present(r.extras)) {
    if (!t.decisions || r.action !== "reject" || present(r.reject_text) || !Array.isArray(r.picks)) return null;
    const extras = Array.isArray(r.extras) ? r.extras.map((e) => ({ no: Number((e as { decision?: unknown } | null)?.decision) - 1, option: (e as { option?: unknown } | null)?.option })) : r.extras;
    const s = parseSuggestion(t.decisions, r.picks.map((n) => (typeof n === "number" ? n - 1 : n)), extras);
    if (!s || s.extras.some((e) => hasMoney(e.option))) return null;
    return { action: "reject", rejectText: shortReply(s.picks.map((opt) => ({ opt }))), ...s, words: pickWords(withExtras(t.decisions, s.extras), s.picks) };
  }
  // 決める事のある報告に、文だけの「続けて依頼する」は出させない(人間が押して返せない案になる)
  if (t.decisions && r.action === "reject") return null;
  const action = r.action;
  if (typeof action !== "string" || !(REPORT_ACTIONS as readonly string[]).includes(action)) return null;
  const rejectText = str(r.reject_text);
  if (action === "reject") {
    if (!rejectText || rejectText.length > REJECT_TEXT_MAX || hasMoney(rejectText)) return null;
    return { action, rejectText };
  }
  if (rejectText) return null;
  return { action: action as ReportAction, rejectText: null };
}

/**
 * クローンの下書きを残す(propose_drafts)。この回に渡した物だけを受ける。形の違う物と、同じ物の2つ目は外す(回は止めない)。
 * 渡した後に閉じた物(人間が先に答えた・AI が取り下げた)も外す。1回に DRAFTS_PER_RUN 件まで
 */
export function proposeDrafts(items: unknown[], targets: DraftTargetItem[], runId: number | null, now = new Date()): DraftsOutcome {
  const db = getDb();
  const at = now.toISOString();
  return db.transaction(() => {
    const byKey = new Map(targets.map((t) => [`${t.target}:${t.id}`, t]));
    const drafted = draftedKeys();
    const seen = new Set<string>();
    const out: DraftsOutcome = { added: [], invalid: 0, duplicate: 0, closed: 0 };
    items.forEach((raw, i) => {
      if (i >= DRAFTS_PER_RUN || !raw || typeof raw !== "object") {
        out.invalid++;
        return;
      }
      const r = raw as Record<string, unknown>;
      const t = typeof r.id === "number" ? byKey.get(`${String(r.target)}:${r.id}`) : undefined;
      const reason = str(r.reason);
      const body = t ? bodyOf(t, r) : null;
      if (!t || !body || !reason || reason.length > DRAFT_REASON_MAX || hasMoney(reason)) {
        out.invalid++;
        return;
      }
      const key = `${t.target}|${t.taskId}|${t.targetId}`;
      if (seen.has(key) || drafted.has(key)) {
        out.duplicate++;
        return;
      }
      if (!stillOpen(t)) {
        out.closed++;
        return;
      }
      seen.add(key);
      const id = Number(
        db.get<{ id: number }>(sql`INSERT INTO clone_drafts (target_kind, target_id, task_id, ai, draft, reason, status, run_id, created_at)
          VALUES (${t.target}, ${t.targetId}, ${t.taskId}, ${t.ai}, ${JSON.stringify(body)}, ${reason}, 'pending', ${runId}, ${at}) RETURNING id`)!.id
      );
      out.added.push(getDraft(id)!);
    });
    return out;
  });
}

/**
 * ほかの形で閉じた物の下書きを expired にする(AI が質問を取り下げた・タスクを消した・片付けた・報告が選ばれずに動いた)。
 * 人間が答えた・選んだ物は、答えた時に lib/clone/outcome.ts が閉じている。戻り値は閉じた数
 */
export function expireDrafts(now = new Date()): number {
  const db = getDb();
  const at = now.toISOString();
  const q = db.run(sql`UPDATE clone_drafts SET status = 'expired', resolved_at = ${at}
    WHERE status = 'pending' AND target_kind = 'question' AND NOT EXISTS (
      SELECT 1 FROM questions q JOIN tasks t ON t.id = q.task_id
      WHERE q.id = CAST(clone_drafts.target_id AS INTEGER) AND q.answered_at IS NULL AND t.status NOT IN ('done', 'archived'))`);
  const r = db.run(sql`UPDATE clone_drafts SET status = 'expired', resolved_at = ${at}
    WHERE status = 'pending' AND target_kind = 'report' AND NOT EXISTS (
      SELECT 1 FROM tasks t WHERE t.id = clone_drafts.task_id AND t.status = 'doing' AND t.reported_at = clone_drafts.target_id)`);
  return Number(q.changes ?? 0) + Number(r.changes ?? 0);
}

// ---- 画面に出す下書き ----

/** 未回答の質問の下書き(人間が選ぶ前の物だけ) */
export function questionDrafts(questionIds: number[]): Map<number, DraftView> {
  const out = new Map<number, DraftView>();
  if (questionIds.length === 0) return out;
  const ids = questionIds.map((n) => sql`${String(n)}`);
  const rows = getDb().all<DraftRow>(
    sql`SELECT * FROM clone_drafts WHERE target_kind = 'question' AND status = 'pending' AND target_id IN (${sql.join(ids, sql`, `)})`
  );
  for (const r of rows) out.set(Number(r.target_id), draftView(toDraft(r)));
  return out;
}

/** 人間が選ぶ前の報告の下書き。同じ報告(報告の時刻)の物だけ */
export function reportDrafts(reports: { id: string; reportedAt?: string | null }[]): Map<string, DraftView> {
  const out = new Map<string, DraftView>();
  const list = reports.filter((t): t is { id: string; reportedAt: string } => !!t.reportedAt);
  if (list.length === 0) return out;
  const rows = getDb().all<DraftRow>(
    sql`SELECT * FROM clone_drafts WHERE target_kind = 'report' AND status = 'pending' AND task_id IN (${sql.join(
      list.map((t) => sql`${t.id}`),
      sql`, `
    )})`
  );
  const want = new Map(list.map((t) => [t.id, t.reportedAt]));
  for (const r of rows) if (want.get(r.task_id) === r.target_id) out.set(r.task_id, draftView(toDraft(r)));
  return out;
}

/** 1つのタスクの下書き(タスクの窓が読む)。報告は、今の報告の物だけ */
export function draftsForTask(taskId: string): { report: DraftView | null; questions: Record<string, DraftView> } {
  const t = getDb().get<{ status: string; reported_at: string | null }>(sql`SELECT status, reported_at FROM tasks WHERE id = ${taskId}`);
  const report = t && t.status === "doing" && t.reported_at ? reportDrafts([{ id: taskId, reportedAt: t.reported_at }]).get(taskId) ?? null : null;
  const qids = getDb()
    .all<{ id: number }>(sql`SELECT id FROM questions WHERE task_id = ${taskId} AND answered_at IS NULL`)
    .map((r) => r.id);
  const questions: Record<string, DraftView> = {};
  for (const [id, d] of questionDrafts(qids)) questions[String(id)] = d;
  return { report, questions };
}

// ---- 種類と数 ----

export interface KindStat {
  /** 「AI の名前|question」か「AI の名前|report」 */
  key: string;
  ai: string;
  aiLabel: string;
  target: DraftTarget;
  enabled: boolean;
  enabledAt: string | null;
  /** 作った下書きの数 */
  drafts: number;
  used: number;
  edited: number;
  other: number;
  expired: number;
  /** 人間が「案を消す」で消した数(#1625)。割合には入れない */
  dismissed: number;
  /** クローンが答えた数(段3) */
  answered: number;
  pending: number;
  /** そのまま ÷(そのまま + 直した + ほか)。どれも0なら null */
  rate: number | null;
  /** 直近 OFFER_WINDOW 件(人間が選んだ物。「まだ」を押した後の物)のうち、そのままの数 */
  recent: { judged: number; used: number };
  /** 「(AI 名)の質問を任せますか」を出すか */
  offer: boolean;
}

type KindRow = { kind: string; enabled: number; enabled_at: string | null; disabled_at: string | null; offered_at: string | null; declined_at: string | null };

function kindRows(): Map<string, KindRow> {
  return new Map(getDb().all<KindRow>(sql`SELECT * FROM clone_kinds`).map((r) => [r.kind, r]));
}

const parseKind = (key: string): { ai: string; target: DraftTarget } | null => {
  const m = /^(ai:[^|]{1,100})\|(question|report)$/.exec(key);
  return m ? { ai: m[1], target: m[2] as DraftTarget } : null;
};

/** 直近の、人間が選んだ下書き(そのまま・直した・ほか)。since より後に選んだ物だけ */
function recentJudged(ai: string, target: DraftTarget, since: string | null): { judged: number; used: number } {
  const rows = getDb().all<{ status: string }>(
    sql`SELECT status FROM clone_drafts WHERE ai = ${ai} AND target_kind = ${target} AND status IN ('used', 'edited', 'other')
      AND resolved_at > ${since ?? ""} ORDER BY resolved_at DESC, id DESC LIMIT ${OFFER_WINDOW}`
  );
  return { judged: rows.length, used: rows.filter((r) => r.status === "used").length };
}

/**
 * 種類ごとの数と、任せるかを聞くか。下書きのある種類と、人間が入れ・切りした種類を並べる。
 * 聞くのは質問の種類だけ(報告は任せない。#268)。聞いた時刻を残す(同じ回の物は残し直さない)
 */
export function kindStats(now = new Date()): KindStat[] {
  const db = getDb();
  const kinds = kindRows();
  const counts = new Map<string, Record<string, number>>();
  for (const r of db.all<{ ai: string; target_kind: string; status: string; n: number }>(
    sql`SELECT ai, target_kind, status, count(*) AS n FROM clone_drafts GROUP BY ai, target_kind, status`
  )) {
    const key = `${r.ai}|${r.target_kind}`;
    counts.set(key, { ...(counts.get(key) ?? {}), [r.status]: r.n });
  }
  const keys = [...new Set([...counts.keys(), ...kinds.keys()])].filter((k) => parseKind(k));
  const aliases = getAiAliases();
  const out = keys.map((key): KindStat => {
    const { ai, target } = parseKind(key)!;
    const c = counts.get(key) ?? {};
    const k = kinds.get(key);
    const n = (s: string) => c[s] ?? 0;
    const judged = n("used") + n("edited") + n("other");
    const recent = recentJudged(ai, target, k?.declined_at ?? null);
    const enabled = k?.enabled === 1;
    const offer = target === "question" && !enabled && recent.judged >= OFFER_WINDOW && recent.used >= OFFER_USED;
    if (offer && (!k?.offered_at || (k.declined_at && k.offered_at < k.declined_at))) {
      db.run(sql`INSERT INTO clone_kinds (kind, enabled, offered_at) VALUES (${key}, 0, ${now.toISOString()})
        ON CONFLICT(kind) DO UPDATE SET offered_at = excluded.offered_at`);
    }
    return {
      key,
      ai,
      aiLabel: aiDisplayName(ai.replace(/^ai:/, ""), aliases),
      target,
      enabled,
      enabledAt: k?.enabled_at ?? null,
      drafts: Object.values(c).reduce((a, b) => a + b, 0),
      used: n("used"),
      edited: n("edited"),
      other: n("other"),
      expired: n("expired"),
      dismissed: n("dismissed"),
      answered: n("answered"),
      pending: n("pending"),
      rate: judged === 0 ? null : n("used") / judged,
      recent,
      offer,
    };
  });
  return out.sort((a, b) => a.aiLabel.localeCompare(b.aiLabel, "ja") || (a.target === b.target ? 0 : a.target === "question" ? -1 : 1));
}

/** 「任せますか」を出している数(画面の「クローン(N)」に足す) */
export function offerCount(now = new Date()): number {
  return kindStats(now).filter((k) => k.offer).length;
}

export type KindAction = "enable" | "disable" | "decline";

/**
 * 人間が種類を入れる(enable)・切る(disable)・「まだ」と返す(decline)。人間の口(app/api/clone/kinds)だけが呼ぶ。
 * 入れられるのは質問の種類で、下書きが1件以上ある物だけ。報告は任せない(#268)
 */
export function setKind(key: unknown, action: unknown, now = new Date()): KindStat {
  if (typeof key !== "string" || !parseKind(key)) throw new ValidationError("種類の名前が違います");
  const { ai, target } = parseKind(key)!;
  if (action !== "enable" && action !== "disable" && action !== "decline") throw new ValidationError("action は enable・disable・decline のどれかです");
  if (target === "report") throw new ValidationError("報告は人間が選びます(#268)。秘書に任せられるのは質問だけです");
  const db = getDb();
  const at = now.toISOString();
  if (action === "enable") {
    const has = db.get(sql`SELECT 1 AS n FROM clone_drafts WHERE ai = ${ai} AND target_kind = 'question' LIMIT 1`);
    if (!has) throw new ValidationError("まだ下書きの無い種類です。下書きが付いてから入れてください");
    db.run(sql`INSERT INTO clone_kinds (kind, enabled, enabled_at) VALUES (${key}, 1, ${at})
      ON CONFLICT(kind) DO UPDATE SET enabled = 1, enabled_at = excluded.enabled_at`);
  } else if (action === "disable") {
    db.run(sql`INSERT INTO clone_kinds (kind, enabled, disabled_at) VALUES (${key}, 0, ${at})
      ON CONFLICT(kind) DO UPDATE SET enabled = 0, disabled_at = excluded.disabled_at`);
  } else {
    db.run(sql`INSERT INTO clone_kinds (kind, enabled, declined_at) VALUES (${key}, 0, ${at})
      ON CONFLICT(kind) DO UPDATE SET declined_at = excluded.declined_at`);
  }
  return kindStats(now).find((k) => k.key === key) ?? {
    key,
    ai,
    aiLabel: aiDisplayName(ai.replace(/^ai:/, ""), getAiAliases()),
    target,
    enabled: action === "enable",
    enabledAt: action === "enable" ? at : null,
    drafts: 0,
    used: 0,
    edited: 0,
    other: 0,
    expired: 0,
    dismissed: 0,
    answered: 0,
    pending: 0,
    rate: null,
    recent: { judged: 0, used: 0 },
    offer: false,
  };
}

// ---- 段3: クローンが答える ----

export interface CloneAnswer {
  id: number;
  at: string;
  questionId: number;
  taskId: string;
  seq: number | null;
  title: string | null;
  question: string | null;
  kind: string;
  aiLabel: string;
  option: string;
  reason: string;
  /** 人間が「違う」を押した時刻(#1336)。押していなければ null */
  wrongAt: string | null;
}

type CloneAnswerRow = {
  id: number;
  at: string;
  question_id: number;
  task_id: string;
  seq: number | null;
  title: string | null;
  text: string | null;
  kind: string;
  option: string;
  reason: string;
  wrong_at: string | null;
};
const ANSWER_COLS = sql.raw(
  "a.id, a.at, a.question_id, a.task_id, t.seq, t.title, q.text, a.kind, a.option, a.reason, a.wrong_at FROM clone_answers a LEFT JOIN tasks t ON t.id = a.task_id LEFT JOIN questions q ON q.id = a.question_id"
);
const toCloneAnswer = (r: CloneAnswerRow, aliases: Record<string, string>): CloneAnswer => ({
  id: r.id,
  at: r.at,
  questionId: r.question_id,
  taskId: r.task_id,
  seq: r.seq,
  title: r.title,
  question: r.text,
  kind: r.kind,
  aiLabel: aiDisplayName(r.kind.split("|")[0].replace(/^ai:/, ""), aliases),
  option: r.option,
  reason: r.reason,
  wrongAt: r.wrong_at,
});

/** クローンが答えた物(新しい順)。画面の「クローンが答えた物」 */
export function listCloneAnswers(limit = ANSWERS_SHOWN): CloneAnswer[] {
  const aliases = getAiAliases();
  return getDb()
    .all<CloneAnswerRow>(sql`SELECT ${ANSWER_COLS} ORDER BY a.at DESC, a.id DESC LIMIT ${limit}`)
    .map((r) => toCloneAnswer(r, aliases));
}

/** クローンが答えた物を1件。無ければ null */
export function getCloneAnswer(id: number): CloneAnswer | null {
  const r = getDb().get<CloneAnswerRow>(sql`SELECT ${ANSWER_COLS} WHERE a.id = ${id}`);
  return r ? toCloneAnswer(r, getAiAliases()) : null;
}

/**
 * クローンの答えに、人間が「違う」を押した(#1336)。人間の画面の口(app/api/clone/answers)だけが呼ぶ。
 * - タスクに人間のコメントを書く。聞いた AI は、返事を待つコメント(needsResponse)として読み、質問し直す
 * - その答えに「違う」の印を付ける。2回目は断る
 * - その種類(AI × 質問)を任せるのをやめる(setKind の disable。入れ直すのは人間)
 * コメントを書けない時(タスクが消えた)は、印も種類も変えずに断る(3つは1つの書き込みで、揃って残すか、どれも残さない)。
 * 答えそのものは取り消さない(クローンの答えは取り消さない、の決まりのまま。直し方をコメントで伝える)
 */
export function markCloneAnswerWrong(id: number, now = new Date()): CloneAnswer {
  const db = getDb();
  return db.transaction(() => {
    const row = getCloneAnswer(id);
    if (!row) throw new ValidationError("その秘書の答えは見つかりませんでした");
    if (row.wrongAt) throw new ValidationError("この答えには、もう「違う」を伝えてあります");
    const head = clip((row.question ?? "").replace(/\s+/g, " ").trim(), 60);
    const text = [
      `質問 q${row.questionId}「${head}」に、秘書が「${row.option}」と答えましたが、違います。`,
      "秘書の答えで進めず、もう一度 ask_human で私に聞いてください。",
      "(秘書の画面の「違う」から書きました。この種類の質問は、秘書に任せるのをやめました)",
    ].join("\n");
    if (!addComment(row.taskId, text, "human")) {
      throw new ValidationError("タスクが見つからないため、AI に聞き直しを頼めませんでした。「違う」の印は付けていません");
    }
    db.run(sql`UPDATE clone_answers SET wrong_at = ${now.toISOString()} WHERE id = ${id}`);
    setKind(row.kind, "disable", now);
    return getCloneAnswer(id)!;
  });
}

function setHeld(id: number, why: string): void {
  getDb().run(sql`UPDATE clone_drafts SET held = ${why} WHERE id = ${id}`);
}

/**
 * 段3。その回で作った質問の下書きのうち、人間が任せた種類の物に、クローンが答える。
 * 答えない物(守りが断った・人間が待ちにした・「あとで」にしまった)は、下書きのまま人間に残し、訳を held に残す。
 * 報告には何もしない(完了にする・取り下げるは人間だけ。#268)
 */
export function answerEnabled(drafts: Draft[], runId: number | null, now = new Date()): { answered: number; held: number } {
  const out = { answered: 0, held: 0 };
  const list = drafts.filter((d) => d.target === "question" && d.status === "pending" && kindEnabled(kindKey(d.ai, "question")));
  if (list.length === 0) return out;
  const taskIds = [...new Set(list.map((d) => d.taskId))];
  // 人間が「待ちにする」(#460)・「あとで」(#998)にした物は、人間が待つと決めた物なので答えない
  const waits = waitingItems(taskIds);
  const asides = asideItems(taskIds, now.getTime());
  for (const d of list) {
    const body = d.body as QuestionDraftBody;
    const q = getDb().get<{ text: string; options: string | null; human_only: number }>(
      sql`SELECT text, options, human_only FROM questions WHERE id = ${Number(d.targetId)}`
    );
    let options: string[] = [];
    try {
      const v = JSON.parse(q?.options ?? "[]");
      if (Array.isArray(v)) options = v.map(String);
    } catch {
      options = [];
    }
    const why = waits.has(d.taskId)
      ? "あなたが「待ちにする」にした質問です"
      : asides.has(d.taskId)
        ? "あなたが「あとで」にしまった質問です"
        : q
          ? cloneAnswerRefusal({ text: q.text, options, humanOnly: q.human_only === 1 }, body.answer)
          : "質問が見つかりません";
    if (why) {
      setHeld(d.id, why);
      out.held++;
      continue;
    }
    try {
      answerQuestionAsClone(Number(d.targetId), body.answer, d.reason, (_result, row) => {
        const task = getDb().get<{ seq: number | null; title: string }>(sql`SELECT seq, title FROM tasks WHERE id = ${row.taskId}`);
        getDb().run(sql`INSERT INTO clone_answers (question_id, task_id, kind, option, reason, draft_id, run_id, at)
          VALUES (${row.id}, ${row.taskId}, ${kindKey(d.ai, "question")}, ${body.answer}, ${d.reason}, ${d.id}, ${runId}, ${new Date().toISOString()})`);
        recordCloneAnswer({ taskId: row.taskId, seq: task?.seq ?? null, title: task?.title ?? "", question: row.text, answer: body.answer });
        return true;
      });
      // 持っていた質問の通知は、もう送らない(答えの済んだ質問を知らせない)
      dropPendingPush(`question-${d.targetId}`);
      out.answered++;
    } catch (e) {
      if (!(e instanceof ValidationError)) throw e;
      setHeld(d.id, e.message);
      out.held++;
    }
  }
  return out;
}

// ---- 回に渡す物(人間の前の答え・下書きの結果・一言) ----

const REPORT_LABEL: Record<string, string> = { approve: "完了にする", reject: "続けて依頼する", withdraw: "取り下げる", takeover: "自分で続ける" };

/** 人間が前に答えた質問(新しい順)。取り下げは入れない。クローンの答えも入れない(人間の答えから学ぶ) */
export function recentHumanAnswers(
  limit = 15
): { asker: string; seq: number | null; title: string; question: string; answer: string; options: string[]; aiPick: string | null }[] {
  return getDb()
    .all<{ asked_by: string; seq: number | null; title: string; text: string; answer: string; options: string | null; ai_pick: string | null }>(
      sql`SELECT q.asked_by, t.seq, t.title, q.text, q.answer, q.options, q.ai_pick FROM questions q JOIN tasks t ON t.id = q.task_id
        WHERE q.answered_by = 'human' AND q.answer IS NOT NULL AND q.answer NOT LIKE '(取り下げ%' AND q.asked_by LIKE 'ai:%'
        ORDER BY q.answered_at DESC, q.id DESC LIMIT ${limit}`
    )
    .map((r) => {
      let options: string[] = [];
      try {
        const v = JSON.parse(r.options ?? "[]");
        if (Array.isArray(v)) options = v.map(String);
      } catch {
        options = [];
      }
      // AI の案(#1338)。人間の答えとの差を、クローンが学ぶ
      return { asker: r.asked_by, seq: r.seq, title: r.title, question: r.text, answer: r.answer, options, aiPick: r.ai_pick };
    });
}

/** 人間が前に選んだ報告(新しい順)。AI の報告への選び方だけ */
export function recentReportChoices(limit = 15): { asker: string | null; seq: number | null; title: string; result: string; reason: string | null }[] {
  return getDb()
    .all<{ detail: string | null; seq: number | null; title: string; reported_by: string | null }>(
      sql`SELECT a.detail, t.seq, t.title, t.reported_by FROM activity_log a JOIN tasks t ON t.id = a.task_id
        WHERE a.action = 'review' AND a.actor = 'human' ORDER BY a.created_at DESC, a.id DESC LIMIT ${limit * 2}`
    )
    .flatMap((r) => {
      try {
        const d = JSON.parse(r.detail ?? "{}") as { result?: unknown; reason?: unknown };
        const result = typeof d.result === "string" ? d.result : "";
        if (!(result in REPORT_LABEL)) return [];
        return [{ asker: r.reported_by, seq: r.seq, title: r.title, result: REPORT_LABEL[result], reason: typeof d.reason === "string" ? replyInWords(d.reason) : null }];
      } catch {
        return [];
      }
    })
    .slice(0, limit);
}

/** 前の下書きと、人間が選んだ物(新しい順)。そのまま・直した・ほかの物だけ */
export function recentOutcomes(limit = 20): { draft: Draft; seq: number | null; title: string }[] {
  return getDb()
    .all<DraftRow & { seq: number | null; title: string }>(
      sql`SELECT d.*, t.seq, t.title FROM clone_drafts d LEFT JOIN tasks t ON t.id = d.task_id
        WHERE d.status IN ('used', 'edited', 'other') ORDER BY d.resolved_at DESC, d.id DESC LIMIT ${limit}`
    )
    .map((r) => ({ draft: toDraft(r), seq: r.seq, title: r.title ?? "" }));
}

/** 人間がクローンの答えに書いた一言(「AI が変えた物」の「AI に一言」。#1227)。新しい順 */
export function cloneLessons(limit = 10): { at: string; what: string | null; note: string }[] {
  return getDb().all<{ at: string; what: string | null; note: string }>(
    sql`SELECT note_at AS at, what, note FROM ai_change_reviews WHERE target = 'clone' AND note IS NOT NULL ORDER BY note_at DESC LIMIT ${limit}`
  );
}

export { clip as clipText };
