import { and, inArray, isNull, notInArray, sql } from "drizzle-orm";
import type { Actor } from "../auth";
import { getDb } from "../db";
import { tasks } from "../schema";
import { getTask, toApi, updateTask, ValidationError, type Task } from "../tasks";
import { isWaitingOn } from "../place";
import { categoryOf } from "../frameRules";
import { getFrameSettings } from "../frames";
import { planLabel } from "../planLabel";
import { requestPrep } from "../prep";
import { tokyoDay } from "../chat/time";
import { asideItems } from "../aside";
import { isTodayOn, todayKey } from "../todayMarkRules";

/**
 * 日付なしの仕分けの下書き(#1485)。人間は「日付なしのタスクの仕分けが難しくて困ってる」
 * 「一個一個みていって判断できる量じゃなくなってきた」と書き、見本から A を選んだ(質問655)。
 * 秘書が朝に1回、ホームの「日付なし」に並ぶ人間のタスクの行き先と訳を下書きする。
 * 人間は行き先ごとに「このとおり」を1回押す。違う物だけ「外す」。
 * 秘書は何も変えない。変えるのは、人間が「このとおり」を押した時だけ(actor は人間)
 */

/** 行き先。week = 今週やる(今週の空いた日に予定日)・later = いつか(Backlog)・ai = AI に下調べを頼む・drop = やめる候補(印だけ) */
export const TRIAGE_DESTS = ["week", "later", "ai", "drop"] as const;
export type TriageDest = (typeof TRIAGE_DESTS)[number];
export const TRIAGE_LABEL: Record<TriageDest, string> = {
  week: "今週やる",
  later: "いつか(Backlog)",
  ai: "AI に下調べを頼む",
  drop: "やめる候補",
};
/** 「このとおり」で何が起きるか(画面の1行) */
export const TRIAGE_ACTION: Record<TriageDest, string> = {
  week: "今週の空いた日に予定日を付ける",
  later: "Backlog へ下げる(ホームから消え、週の振り返りで見る)",
  ai: "下調べを AI に頼む(決めるのはあなた)",
  drop: "「やめる候補」の札を付ける。取り下げはしない",
};
/** やめる候補に付ける札 */
export const DROP_TAG = "やめる候補";
/** 1回に下書きする数 */
export const TRIAGE_PER_RUN = 40;
/** 訳の長さ */
export const TRIAGE_WHY_MAX = 60;
/** 「外す」を押した物は、この日数のあいだ下書きしない */
export const TRIAGE_SKIP_DAYS = 14;

const DAY_MS = 86_400_000;

export interface TriageTarget {
  task: Task;
  theme: string | null;
  plan: string | null;
  /** 最後に動いてからの日数 */
  idleDays: number;
}

/** 開いている(下書きを待つ)仕分けの行 */
interface DraftRow {
  id: number;
  task_id: string;
  dest: string;
  why: string;
  run_id: number | null;
  created_at: string;
  status: string;
}

/**
 * 下書きの対象: ホームの「日付なし」に出る、人間のタスク。
 * Todo・作業中・Inbox で、予定日も締切も無く、待ちでもない物。今日やるの旗・ピン留め・「あとで」の物と、
 * 子を持つ物(計画の親)は外す。「外す」を押してから TRIAGE_SKIP_DAYS 日の物も外す
 */
export function triageTargets(now = new Date()): TriageTarget[] {
  const db = getDb();
  const rows = db
    .select()
    .from(tasks)
    .where(
      and(
        inArray(tasks.status, ["inbox", "todo", "doing"]),
        isNull(tasks.scheduledDate),
        isNull(tasks.dueDate),
        isNull(tasks.pinnedAt),
        // 完了した後のやり取りの途中(#1816)は、済んだ物。日付は控えて外してある
        isNull(tasks.talk),
        notInArray(tasks.assigneeType, ["ai"]),
      ),
    )
    .all()
    .map(toApi);
  // 今日やるの日は、ホームと同じ決まり(朝4時で区切る。lib/todayMarkRules.ts)
  const day = todayKey(now);
  const parents = new Set(
    db
      .all<{ p: string }>(sql`SELECT DISTINCT parent_id AS p FROM tasks WHERE parent_id IS NOT NULL AND status NOT IN ('archived')`)
      .map((r) => r.p),
  );
  const since = new Date(now.getTime() - TRIAGE_SKIP_DAYS * DAY_MS).toISOString();
  const skipped = new Set(
    db.all<{ t: string }>(sql`SELECT task_id AS t FROM triage_drafts WHERE status = 'skipped' AND decided_at > ${since}`).map((r) => r.t),
  );
  const ids = rows.map((t) => t.id);
  const aside = asideItems(ids, now.getTime());
  const settings = getFrameSettings();
  const names = new Map(settings.categories.map((c) => [c.id, c.name]));
  return rows
    .filter((t) => !isWaitingOn(t) && !isTodayOn(t, day) && !parents.has(t.id) && !skipped.has(t.id) && !aside.has(t.id))
    .map((t) => {
      const theme = categoryOf(t, settings);
      return {
        task: t,
        theme: theme ? (names.get(theme) ?? null) : null,
        plan: planLabel(t.title),
        idleDays: Math.max(0, Math.floor((now.getTime() - Date.parse(t.movedAt ?? t.updatedAt)) / DAY_MS)),
      };
    })
    .sort((a, b) => b.idleDays - a.idleDays || (a.task.seq ?? 0) - (b.task.seq ?? 0));
}

/** 開いている下書き(タスクごとに新しい1件) */
function pendingRows(): DraftRow[] {
  return getDb().all<DraftRow>(sql`SELECT * FROM triage_drafts WHERE status = 'pending' ORDER BY id`);
}

/** 下書きを待つ対象(開いている下書きの無い物)。1回の数まで */
export function triageQueue(now = new Date()): TriageTarget[] {
  const drafted = new Set(pendingRows().map((r) => r.task_id));
  return triageTargets(now)
    .filter((t) => !drafted.has(t.task.id))
    .slice(0, TRIAGE_PER_RUN);
}

/** 最近「外す」を押された下書き(秘書が次に同じ行き先を出さないように、最初の発言で渡す) */
export function recentSkips(limit = 20): { seq: number | null; title: string; dest: TriageDest; why: string }[] {
  return getDb()
    .all<{ seq: number | null; title: string; dest: string; why: string }>(
      sql`SELECT t.seq AS seq, t.title AS title, d.dest AS dest, d.why AS why FROM triage_drafts d JOIN tasks t ON t.id = d.task_id
          WHERE d.status = 'skipped' ORDER BY d.decided_at DESC LIMIT ${limit}`,
    )
    .map((r) => ({ ...r, dest: r.dest as TriageDest }));
}

export interface TriageOutcome {
  added: number;
  /** 形が違う(番号が対象に無い・行き先が無い・同じタスクが2回) */
  invalid: number;
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * 秘書の下書きを受け取る。items は { seq, dest, why }。対象に無い番号・知らない行き先・同じタスクの2回目は外す。
 * 同じタスクの前の下書きは、新しい物で置き換える(前の物は expired)
 */
export function proposeTriage(items: unknown[], targets: TriageTarget[], runId: number | null, at = new Date()): TriageOutcome {
  const bySeq = new Map(targets.map((t) => [t.task.seq, t.task]));
  const seen = new Set<string>();
  const db = getDb();
  let added = 0;
  let invalid = 0;
  db.transaction(() => {
    for (const raw of items) {
      const it = (raw ?? {}) as { seq?: unknown; dest?: unknown; why?: unknown };
      const task = typeof it.seq === "number" ? bySeq.get(it.seq) : undefined;
      const dest = typeof it.dest === "string" && (TRIAGE_DESTS as readonly string[]).includes(it.dest) ? (it.dest as TriageDest) : null;
      if (!task || !dest || seen.has(task.id)) {
        invalid++;
        continue;
      }
      seen.add(task.id);
      const why = oneLine(typeof it.why === "string" ? it.why : "").slice(0, TRIAGE_WHY_MAX);
      db.run(sql`UPDATE triage_drafts SET status = 'expired', decided_at = ${at.toISOString()} WHERE task_id = ${task.id} AND status = 'pending'`);
      db.run(sql`INSERT INTO triage_drafts (task_id, dest, why, run_id, created_at, status) VALUES (${task.id}, ${dest}, ${why}, ${runId}, ${at.toISOString()}, 'pending')`);
      added++;
    }
  });
  return { added, invalid };
}

export interface TriageItem {
  draftId: number;
  taskId: string;
  seq: number | null;
  title: string;
  theme: string | null;
  idleDays: number;
  why: string;
}
export interface TriageView {
  buckets: { dest: TriageDest; label: string; action: string; items: TriageItem[] }[];
  /** 下書きの無い対象の数(次の朝の回か「下書きを作る」で下書きする) */
  waiting: number;
  /** いちばん新しい下書きの時刻 */
  draftedAt: string | null;
}

/** 画面の形。まだ対象の物だけを出す(人間が手で日付を付けた・済ませた物は消える) */
export function triageView(now = new Date()): TriageView {
  const targets = new Map(triageTargets(now).map((t) => [t.task.id, t]));
  const rows = pendingRows();
  const buckets = TRIAGE_DESTS.map((dest) => ({ dest, label: TRIAGE_LABEL[dest], action: TRIAGE_ACTION[dest], items: [] as TriageItem[] }));
  let draftedAt: string | null = null;
  const drafted = new Set<string>();
  for (const r of rows) {
    const t = targets.get(r.task_id);
    if (!t) continue;
    drafted.add(r.task_id);
    if (!draftedAt || r.created_at > draftedAt) draftedAt = r.created_at;
    buckets
      .find((b) => b.dest === r.dest)
      ?.items.push({ draftId: r.id, taskId: t.task.id, seq: t.task.seq, title: t.task.title, theme: t.theme, idleDays: t.idleDays, why: r.why });
  }
  return { buckets: buckets.filter((b) => b.items.length > 0), waiting: [...targets.keys()].filter((id) => !drafted.has(id)).length, draftedAt };
}

const humanOnly = (actor: Actor) => {
  if (actor !== "human") throw new ValidationError("仕分けの下書きを当てるのは、人間だけです");
};

/** 今週(東京の今日から土曜まで)で、予定日の付いた物がいちばん少ない日。同じなら早い日 */
function quietDays(now: Date): string[] {
  const today = tokyoDay(now);
  const dow = new Date(`${today}T00:00:00Z`).getUTCDay();
  const out: string[] = [];
  for (let i = 0; i <= 6 - dow; i++) out.push(new Date(Date.parse(`${today}T00:00:00Z`) + i * DAY_MS).toISOString().slice(0, 10));
  return out;
}

/** 1回の「このとおり」で送れる下書きの番号の数(1回の下書きは多くて TRIAGE_PER_RUN 件。古い下書きも残るので余裕を見る) */
export const TRIAGE_SHOWN_MAX = 500;

/**
 * 画面が見せた下書きの番号(drafts)を読む。送らない時は当てない(35回目)。
 * 画面を開いた後に秘書の回が下書きを足すと、押した時のサーバーの下書きは画面より多い。
 * 見ていない物に予定日を付けたり Backlog へ下げたりしないよう、画面が見せた分だけに当てる
 */
function shownDrafts(drafts: unknown): Set<number> {
  if (!Array.isArray(drafts) || drafts.length === 0 || drafts.length > TRIAGE_SHOWN_MAX || !drafts.every((d) => Number.isInteger(d) && d > 0))
    throw new ValidationError("画面が見せた下書きの番号(drafts)を送ってください。画面を読み直してから、もう一度押してください");
  return new Set(drafts as number[]);
}

/**
 * 行き先ごとの「このとおり」。画面が見せた下書き(drafts)のうち、まだ開いていて対象の物だけに当てる。
 * 画面に無かった下書きには当てない。gone は、見せた後に当てられなくなった数(手で日付を付けた・外した・済ませた物)。
 * week: 今週の空いた日に予定日を付ける(1件ずつ、その時いちばん少ない日へ)。later: Backlog へ。
 * ai: 下調べの子タスクを AI に頼む(#458)。drop: 「やめる候補」の札を付ける(取り下げはしない)
 */
export function applyTriage(dest: unknown, actor: Actor, now = new Date(), drafts?: unknown): { applied: number; failed: number; gone: number } {
  humanOnly(actor);
  if (typeof dest !== "string" || !(TRIAGE_DESTS as readonly string[]).includes(dest)) throw new ValidationError("行き先は week・later・ai・drop のどれかです");
  const shown = shownDrafts(drafts);
  const view = triageView(now);
  const items = (view.buckets.find((b) => b.dest === dest)?.items ?? []).filter((it) => shown.has(it.draftId));
  const gone = shown.size - items.length;
  if (items.length === 0) return { applied: 0, failed: 0, gone };
  const db = getDb();
  const days = quietDays(now);
  const load = new Map(days.map((d) => [d, 0]));
  if (dest === "week") {
    for (const r of db.all<{ d: string; n: number }>(
      sql`SELECT scheduled_date AS d, COUNT(*) AS n FROM tasks WHERE status NOT IN ('done','archived') AND scheduled_date >= ${days[0]} AND scheduled_date <= ${days[days.length - 1]} GROUP BY scheduled_date`,
    ))
      load.set(r.d, r.n);
  }
  let applied = 0;
  let failed = 0;
  for (const it of items) {
    try {
      if (dest === "week") {
        const day = [...load.entries()].sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))[0][0];
        updateTask(it.taskId, { scheduledDate: day }, "human");
        load.set(day, (load.get(day) ?? 0) + 1);
      } else if (dest === "later") updateTask(it.taskId, { status: "backlog" }, "human");
      else if (dest === "ai") requestPrep(it.taskId, it.why ? `仕分けの下書きから: ${it.why}` : undefined, "human");
      else {
        const t = getTask(it.taskId);
        if (t && !t.tags.includes(DROP_TAG)) updateTask(it.taskId, { tags: [...t.tags, DROP_TAG] }, "human");
      }
      db.run(sql`UPDATE triage_drafts SET status = 'applied', decided_at = ${now.toISOString()} WHERE id = ${it.draftId}`);
      applied++;
    } catch (e) {
      if (!(e instanceof ValidationError)) throw e;
      failed++;
    }
  }
  return { applied, failed, gone };
}

/** 「外す」: その下書きを当てず、日付なしに残す。秘書は次の回で、外された行き先を読む */
export function skipTriage(taskId: unknown, actor: Actor, now = new Date()): boolean {
  humanOnly(actor);
  if (typeof taskId !== "string") throw new ValidationError("taskId を送ってください");
  const r = getDb().run(sql`UPDATE triage_drafts SET status = 'skipped', decided_at = ${now.toISOString()} WHERE task_id = ${taskId} AND status = 'pending'`);
  return r.changes > 0;
}

/** 下書きの数(行き先ごと)。画面の頭の1行と、秘書の回の記録に使う */
export function triageCounts(now = new Date()): Record<TriageDest, number> {
  const v = triageView(now);
  const out = { week: 0, later: 0, ai: 0, drop: 0 } as Record<TriageDest, number>;
  for (const b of v.buckets) out[b.dest] = b.items.length;
  return out;
}

