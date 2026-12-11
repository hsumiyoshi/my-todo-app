/**
 * 秘書長の作る順の3(#1348)の、振り分け(route)と順番決め(order)の札。受付の窓に出る。
 *
 * - 振り分け: Inbox の物か、担当の AI が決まっていない物を、事業AI・プライベートAI・開発AI のどれに渡すか。
 *   人間が担当を決めた物は渡さない(人間の担当のタスクは変えない)
 * - 順番: AI の担当のタスクの優先度。人間の担当のタスクは入れない
 * - どちらの札にも「秘書長が決めた」の印と「違う」を出す。「このとおりにする」を押すのは人間の操作(actor は human)
 * - 種類ごとに、人間がそのまま当てた数を数える。直近10件のうち9件がそのままなら、クローンの画面で「任せますか」と聞く
 *   (段3の clone_kinds と同じ形。表も同じ物を「chief|route」「chief|order」で使う)。入れる・切るのは人間だけ
 * - 任せた種類は、秘書長が札をそのまま当てる(actor は chief。札と、クローンの画面に印が残る)。
 *   人間が「違う」を押すと、元に戻し、その種類を任せるのをやめる
 *
 * 札の形と残し方は lib/chat/store.ts、受付の道具の入口は lib/chat/chief.ts。ここは確かめ・当てる・違う・任せる
 */
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { homeProject } from "../aiFeed";
import { getTask, updateTask, ValidationError, type Task } from "../tasks";
import { STATUS_LABEL_JA } from "../labels";
import { addHumanNote, oneLine, type Note } from "../clone/store";
import { CHIEF_ACTOR, hasSecret } from "../clone/chiefRules";
import { ASSIGNEES, assigneeLabel, orderState, routeState, ROUTE_TO, type ChiefOutcome, type OrderState, type RouteState, type RouteTo } from "../chat/store";

export type ChiefKind = "route" | "order";
export const CHIEF_KINDS: readonly ChiefKind[] = ["route", "order"];
export const CHIEF_KIND_LABEL: Record<ChiefKind, string> = { route: "振り分け", order: "順番決め" };
/** clone_kinds に置く名前 */
export const chiefKindKey = (k: ChiefKind) => `chief|${k}`;

/** 任せるかを聞く数え方(段3と同じ): 直近 CHIEF_OFFER_WINDOW 件のうち CHIEF_OFFER_USED 件がそのまま */
export const CHIEF_OFFER_WINDOW = 10;
export const CHIEF_OFFER_USED = 9;
/** 「違う」の時に人間が書く「本当はどうするか」の長さの上限(字)。判断の札と同じ */
export const CHIEF_ANSWER_MAX = 300;

const CLOSED = ["done", "archived"];

/**
 * 人間が担当を決めたか。人間が担当の欄(assigneeType・assigneeId)を変えた記録があれば、人間が決めた物。
 * 人間が作った Inbox の物は、担当がまだ決まっていない(既定の「人間」のまま)と見る
 */
export function humanChoseAssignee(taskId: string): boolean {
  return !!getDb().get(
    sql`SELECT 1 AS n FROM activity_log WHERE task_id = ${taskId} AND actor = 'human' AND action = 'update'
      AND (detail LIKE '%"assigneeType"%' OR detail LIKE '%"assigneeId"%') LIMIT 1`
  );
}

/**
 * 振り分けてよいか。よければ null、だめなら訳。
 * 渡せるのは、終わっていない物のうち、担当の AI が決まっていない AI の物か、人間が担当を決めていない Inbox の物だけ
 */
export function routeRefusal(t: Task | null): string | null {
  if (!t) return "タスクが見つかりません";
  if (CLOSED.includes(t.status)) return "終わったタスクです";
  if (t.status === "waiting" || (t.status === "doing" && t.reportedAt)) return "人間の答えか選ぶのを待っているタスクです";
  if (t.claimedBy) return "AI が作業中です";
  if (t.assigneeType === "ai") return t.assigneeId ? "担当の AI が、もう決まっています" : null;
  if (t.status !== "inbox") return "人間の担当のタスクです(Inbox の物だけを振り分けます)";
  if (humanChoseAssignee(t.id)) return "人間が担当を決めたタスクです";
  return null;
}

/** 順番を変えてよいか(AI の担当で、終わっていない物だけ) */
export function orderRefusal(t: Task | null): string | null {
  if (!t) return "タスクが見つかりません";
  if (CLOSED.includes(t.status)) return "終わったタスクです";
  if (t.assigneeType !== "ai") return "人間の担当のタスクです(順番は AI の担当の物だけ)";
  return null;
}

type Row = { id: number; kind: string; target_task_id: string | null; changes: string | null; applied_at: string | null; dismissed_at: string | null };
const cardRow = (id: number) =>
  getDb().get<Row>(sql`SELECT id, kind, target_task_id, changes, applied_at, dismissed_at FROM chat_proposals WHERE id = ${id}`) ?? null;

/** 札の種類(秘書長の振り分けか順番の札なら、その種類。ほかは null) */
export function chiefCardKind(id: number): ChiefKind | null {
  const k = cardRow(id)?.kind;
  return k === "route" || k === "order" ? k : null;
}

function save(id: number, state: RouteState | OrderState, now: Date): void {
  getDb().run(sql`UPDATE chat_proposals SET changes = ${JSON.stringify(state)}, applied_at = ${now.toISOString()}, told_at = NULL WHERE id = ${id}`);
}

export interface ChiefCardResult {
  kind: ChiefKind;
  outcome: ChiefOutcome;
  task?: Task | null;
  /** 順番の札の、当てた行と飛ばした行の数 */
  set?: number;
  skipped?: number;
  note?: Note | null;
}

/**
 * 振り分けの札を当てる。by = human は人間が押した(to を変えると edited)、chief は任せた種類なので秘書長が当てた。
 * 当てる前の確かめ(routeRefusal)は、呼ぶ側(applyChiefCard)がする
 */
function applyRoute(row: Row, by: "human" | "chief", to: unknown, now: Date): ChiefCardResult {
  const st = routeState(row.changes);
  if (row.applied_at) {
    if (st.outcome === "differed" || st.outcome === "wrong") throw new ValidationError("「違う」と答えた札です");
    return { kind: "route", outcome: st.outcome ?? "used", task: getTask(row.target_task_id ?? "") };
  }
  const target = (to === undefined || to === null ? st.to : to) as RouteTo;
  if (!ROUTE_TO.includes(target)) throw new ValidationError("渡す先は business・private・dev のどれかです");
  const task = getTask(row.target_task_id ?? "");
  if (!task || CLOSED.includes(task.status)) throw new ValidationError("タスクが見つからないか、もう終わっています");
  const aiId = ASSIGNEES[target]!;
  const patch: Record<string, unknown> = { assigneeType: "ai", assigneeId: aiId };
  if (task.status === "inbox") patch.status = "todo";
  if (!task.project) {
    const home = homeProject(aiId, now.getTime());
    if (home) patch.project = home;
  }
  const after = updateTask(task.id, patch, by === "chief" ? CHIEF_ACTOR : "human") ?? task;
  const outcome: ChiefOutcome = by === "chief" ? "direct" : target !== st.to ? "edited" : "used";
  // 前に古くなって断った札でも、今は渡せるなら渡す(その時の訳は消す)
  save(row.id, { ...st, stale: null, outcome, applied: { to: target, assigneeId: aiId, status: after.status, project: after.project } }, now);
  return { kind: "route", outcome, task: after };
}

/** 順番の札を当てる。AI の担当でなくなった行・終わった行は飛ばす */
function applyOrder(row: Row, by: "human" | "chief", now: Date): ChiefCardResult {
  const st = orderState(row.changes);
  if (row.applied_at) {
    if (st.outcome === "differed" || st.outcome === "wrong") throw new ValidationError("「違う」と答えた札です");
    return { kind: "order", outcome: st.outcome ?? "used", set: st.items.filter((i) => i.result === "set").length, skipped: st.items.filter((i) => i.result === "skipped").length };
  }
  const actor = by === "chief" ? CHIEF_ACTOR : "human";
  const items = st.items.map((i) => {
    const t = getTask(i.taskId);
    if (orderRefusal(t)) return { ...i, result: "skipped" as const };
    if (t!.priority !== i.to) updateTask(t!.id, { priority: i.to }, actor);
    return { ...i, result: "set" as const };
  });
  const outcome: ChiefOutcome = by === "chief" ? "direct" : "used";
  save(row.id, { ...st, items, outcome }, now);
  return { kind: "order", outcome, set: items.filter((i) => i.result === "set").length, skipped: items.filter((i) => i.result === "skipped").length };
}

/**
 * 振り分けか順番の札を当てる(人間が押した・任せた種類を秘書長が当てる)。外した札は当てない。
 * 振り分けの札は、当てる前にもう一度確かめる。古くなっていれば、札に訳を残して断る(refuseStaleRoute)
 */
export function applyChiefCard(id: number, by: "human" | "chief", to?: unknown, now = new Date()): ChiefCardResult {
  refuseStaleRoute(id, by);
  const db = getDb();
  return db.transaction(() => {
    const row = cardRow(id);
    if (!row || (row.kind !== "route" && row.kind !== "order")) throw new ValidationError("秘書長の札が見つかりません");
    if (row.dismissed_at) throw new ValidationError("外した札です");
    return row.kind === "route" ? applyRoute(row, by, to, now) : applyOrder(row, by, now);
  });
}

/**
 * まだ当てていない振り分けの札が、古くなっていないか。札を出した後にタスクが変わった時(占有された・名指しされた・
 * 判断待ちや報告待ちになった・人間が担当を決めた・終わった)の訳。古ければ札に訳を残し(画面に出す)、当てずに断る。
 * 人間が押した時も、任せた種類を秘書長が当てる時も同じ(押した人の操作で、変わったタスクを上書きしない)
 */
function refuseStaleRoute(id: number, by: "human" | "chief"): void {
  const row = cardRow(id);
  if (!row || row.kind !== "route" || row.applied_at || row.dismissed_at) return;
  const why = routeRefusal(getTask(row.target_task_id ?? ""));
  if (!why) return;
  getDb().run(sql`UPDATE chat_proposals SET changes = ${JSON.stringify({ ...routeState(row.changes), stale: why })} WHERE id = ${id}`);
  throw new ValidationError(by === "chief" ? `秘書長は渡しません: ${why}` : `渡しませんでした: ${why}。札を出した後に、タスクが変わっています`);
}

/** 「本当はどうするか」の文を確かめる。秘密は断る(決まりは Claude に送るため)。お金の額は断らない */
function answerText(text: unknown): string {
  const answer = typeof text === "string" ? oneLine(text) : "";
  if (answer.length > CHIEF_ANSWER_MAX) throw new ValidationError(`「本当はどうするか」は${CHIEF_ANSWER_MAX}字までです`);
  if (hasSecret(answer)) throw new ValidationError("パスワード・カード番号・口座番号・鍵らしき物があります。その所を消して、書き直してください");
  return answer;
}

/** 戻した・戻さなかった訳。戻さなかった時も、「違う」の印と任せるのをやめる事は残す */
export interface Revert {
  reverted: boolean;
  why: string | null;
}

const statusName = (s: string) => STATUS_LABEL_JA[s] ?? s;

/**
 * 秘書長が当てた振り分けを、元に戻す。次の時は戻さない(訳を返す):
 * 担当がその後に変わった・AI が作業中(占有)・状態が当てた時から動いた(作業中・報告待ちなど)
 */
function revertRoute(st: RouteState, taskId: string): Revert {
  const t = getTask(taskId);
  if (!t || !st.applied) return { reverted: false, why: "タスクが見つかりません" };
  if (t.assigneeType !== "ai" || t.assigneeId !== st.applied.assigneeId) return { reverted: false, why: "その後に担当が変わっています" };
  if (t.claimedBy) return { reverted: false, why: "AI が作業を始めています" };
  if (t.status !== st.applied.status || (t.status === "doing" && t.reportedAt)) {
    return { reverted: false, why: `状態が変わっています(${statusName(st.applied.status)} → ${t.reportedAt ? "報告待ち" : statusName(t.status)})` };
  }
  const patch: Record<string, unknown> = { assigneeType: st.from.assigneeType, assigneeId: st.from.assigneeId ?? "" };
  if (st.from.status !== st.applied.status) patch.status = st.from.status;
  if (!st.from.project && t.project === st.applied.project && st.applied.project) patch.project = "";
  updateTask(t.id, patch, "human");
  return { reverted: true, why: null };
}

/** 秘書長が当てた順番を、元に戻す。今も秘書長が当てた値の行だけ */
function revertOrder(st: OrderState): Revert {
  let n = 0;
  for (const i of st.items) {
    if (i.result !== "set") continue;
    const t = getTask(i.taskId);
    if (!t || t.priority !== i.to || i.from === i.to) continue;
    updateTask(t.id, { priority: i.from } as Record<string, unknown>, "human");
    n++;
  }
  return n > 0 ? { reverted: true, why: null } : { reverted: false, why: "その後に優先度が変わっています" };
}

/**
 * 振り分けか順番の札に「違う」(人間だけ)。text は「本当はどうするか」(書かなくてもよい。書いた時は決まりにする)。
 * - まだ当てていない札: 当てずに閉じる(differed)
 * - 任せた種類で、秘書長が当てた札: 元に戻し(人間がその後に変えた所は触らない)、その種類を任せるのをやめる(wrong)
 * 答えるのは1回だけ
 */
export function differChiefCard(id: number, text: unknown, now = new Date()): ChiefCardResult & Revert {
  const db = getDb();
  return db.transaction(() => {
    const row = cardRow(id);
    if (!row || (row.kind !== "route" && row.kind !== "order")) throw new ValidationError("秘書長の札が見つかりません");
    const kind = row.kind as ChiefKind;
    const st = kind === "route" ? routeState(row.changes) : orderState(row.changes);
    const direct = st.outcome === "direct";
    if (row.applied_at && !direct) throw new ValidationError("この札には、もう答えてあります");
    const answer = answerText(text);
    const what =
      kind === "route"
        ? `秘書長の振り分け「#${(st as RouteState).seq} → ${assigneeLabel((st as RouteState).to)}」と違った`
        : `秘書長の順番「${(st as OrderState).items.map((i) => `#${i.seq}`).join("・").slice(0, 60)}」と違った`;
    const note = answer ? addHumanNote(answer, what, "judgment", id, now) : null;
    let back: Revert = { reverted: false, why: null };
    if (direct) {
      back = kind === "route" ? revertRoute(st as RouteState, row.target_task_id ?? "") : revertOrder(st as OrderState);
      setChiefKind(kind, "disable", now);
    }
    const outcome: ChiefOutcome = direct ? "wrong" : "differed";
    save(
      id,
      { ...st, outcome, answer: answer || null, noteId: note?.id ?? null, ...(direct ? { wrongAt: now.toISOString(), revertNote: back.why } : {}) } as RouteState | OrderState,
      now
    );
    return { kind, outcome, note, ...back };
  });
}

// ---- 任せる種類 ----

type KindRow = { kind: string; enabled: number; enabled_at: string | null; disabled_at: string | null; offered_at: string | null; declined_at: string | null };
const kindRow = (k: ChiefKind) => getDb().get<KindRow>(sql`SELECT * FROM clone_kinds WHERE kind = ${chiefKindKey(k)}`) ?? null;

/** 人間がその種類を任せているか */
export function chiefKindEnabled(k: ChiefKind): boolean {
  return kindRow(k)?.enabled === 1;
}

export interface ChiefKindStat {
  kind: ChiefKind;
  label: string;
  enabled: boolean;
  enabledAt: string | null;
  /** 出した札の数・人間が答えた数・そのまま当てた数・秘書長が当てた数 */
  cards: number;
  used: number;
  edited: number;
  differed: number;
  direct: number;
  wrong: number;
  /** 直近 CHIEF_OFFER_WINDOW 件(人間が答えた物。「まだ」を押した後の物)のうち、そのままの数 */
  recent: { judged: number; used: number };
  /** 「任せますか」を出すか */
  offer: boolean;
}

/** 2つの時刻の遅い方(無い物は見ない) */
const laterOf = (a: string | null, b: string | null): string | null => (a && b ? (a > b ? a : b) : (a ?? b));

/** 直近の、人間が答えた札(そのまま・変えた・違う)。since より後に答えた物だけ */
function recentJudged(k: ChiefKind, since: string | null): { judged: number; used: number } {
  const rows = getDb().all<{ outcome: string }>(
    sql`SELECT json_extract(changes, '$.outcome') AS outcome FROM chat_proposals WHERE kind = ${k} AND applied_at IS NOT NULL AND applied_at > ${since ?? ""}
      AND json_valid(changes) AND json_extract(changes, '$.outcome') IN ('used', 'edited', 'differed') ORDER BY applied_at DESC, id DESC LIMIT ${CHIEF_OFFER_WINDOW}`
  );
  return { judged: rows.length, used: rows.filter((r) => r.outcome === "used").length };
}

/** 種類ごとの数と、任せるかを聞くか。聞いた時刻を残す(段3の kindStats と同じ) */
export function chiefKindStats(now = new Date()): ChiefKindStat[] {
  const db = getDb();
  return CHIEF_KINDS.map((k) => {
    const row = kindRow(k);
    const counts = new Map(
      db
        .all<{ outcome: string | null; n: number }>(
          sql`SELECT CASE WHEN json_valid(changes) THEN json_extract(changes, '$.outcome') END AS outcome, COUNT(*) AS n FROM chat_proposals WHERE kind = ${k} GROUP BY 1`
        )
        .map((r) => [r.outcome ?? "", r.n])
    );
    const n = (o: string) => counts.get(o) ?? 0;
    const enabled = row?.enabled === 1;
    // 数え直す時刻: 「まだ」を押した時刻と、任せるのをやめた時刻(「違う(戻す)」も含む)の、遅い方。
    // やめる前の札で数えると、やめてすぐ「任せますか」が戻る
    const since = laterOf(row?.declined_at ?? null, row?.disabled_at ?? null);
    const recent = recentJudged(k, since);
    const offer = !enabled && recent.judged >= CHIEF_OFFER_WINDOW && recent.used >= CHIEF_OFFER_USED;
    if (offer && (!row?.offered_at || (since !== null && row.offered_at < since))) {
      db.run(sql`INSERT INTO clone_kinds (kind, enabled, offered_at) VALUES (${chiefKindKey(k)}, 0, ${now.toISOString()})
        ON CONFLICT(kind) DO UPDATE SET offered_at = excluded.offered_at`);
    }
    return {
      kind: k,
      label: CHIEF_KIND_LABEL[k],
      enabled,
      enabledAt: row?.enabled_at ?? null,
      cards: [...counts.values()].reduce((a, b) => a + b, 0),
      used: n("used"),
      edited: n("edited"),
      differed: n("differed"),
      direct: n("direct"),
      wrong: n("wrong"),
      recent,
      offer,
    };
  });
}

export type ChiefKindAction = "enable" | "disable" | "decline";

/**
 * 人間が種類を任せる(enable)・やめる(disable)・「まだ」と返す(decline)。人間の口(app/api/chief/kinds)と、
 * 秘書長が当てた札への「違う」(やめる)だけが呼ぶ。任せられるのは、札を1枚以上出した種類だけ
 */
export function setChiefKind(kind: unknown, action: unknown, now = new Date()): ChiefKindStat {
  if (kind !== "route" && kind !== "order") throw new ValidationError("種類は route(振り分け)か order(順番決め)です");
  if (action !== "enable" && action !== "disable" && action !== "decline") throw new ValidationError("action は enable・disable・decline のどれかです");
  const db = getDb();
  const key = chiefKindKey(kind);
  const at = now.toISOString();
  if (action === "enable") {
    if (!db.get(sql`SELECT 1 AS n FROM chat_proposals WHERE kind = ${kind} LIMIT 1`)) throw new ValidationError("まだ札を出していない種類です。札が出てから任せてください");
    db.run(sql`INSERT INTO clone_kinds (kind, enabled, enabled_at) VALUES (${key}, 1, ${at}) ON CONFLICT(kind) DO UPDATE SET enabled = 1, enabled_at = excluded.enabled_at`);
  } else if (action === "disable") {
    db.run(sql`INSERT INTO clone_kinds (kind, enabled, disabled_at) VALUES (${key}, 0, ${at}) ON CONFLICT(kind) DO UPDATE SET enabled = 0, disabled_at = excluded.disabled_at`);
  } else {
    db.run(sql`INSERT INTO clone_kinds (kind, enabled, declined_at) VALUES (${key}, 0, ${at}) ON CONFLICT(kind) DO UPDATE SET declined_at = excluded.declined_at`);
  }
  return chiefKindStats(now).find((s) => s.kind === kind)!;
}
