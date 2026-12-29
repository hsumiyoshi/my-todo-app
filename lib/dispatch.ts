import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "./db";
import { notificationLog, taskDeps, tasks } from "./schema";
import { pushEnabled, sendPushToAll } from "./push";
import { notifyHuman, sendAlertNow } from "./pushQueue";
import { nightHold } from "./night";
import type { Task } from "./tasks";
import { aiDisplayName, getAiAliases } from "./aliases";
import { settled } from "./talk";

/**
 * ディスパッチ: AI委任タスク(assignee=ai)が着手可能(todo)になった瞬間に実行系を呼ぶ。
 * - DISPATCH_WEBHOOK_URL があればそこへPOST(GitHub Actions等で `claude -p ...` を起動する想定)
 * - なければプッシュ通知「AI委任 #n が待機中」(タスクごとに1日1回まで)。
 *   ただし人間自身の操作(UIでのステータス変更・@ai起票)では送らない —
 *   アプリを触っている本人への通知は意味がなく、ステータス巡回のたびに鳴ってうるさいだけ
 * 失敗しても本体の処理は止めない(ベストエフォート)。
 */
export async function dispatchAiTask(task: Task, actor?: string, opts: { reason?: "unclaimed" } = {}): Promise<void> {
  try {
    // 同じ処理の中で片付けた物には送らない(「Archive する」の回答は Todo へ戻してから片付けるので、
    // 片付けた委任に ai_task_ready が飛んでいた)。処理が確定してから今の状態を確かめる
    await new Promise((r) => setTimeout(r, 0));
    const now = getDb().select({ status: tasks.status, assigneeType: tasks.assigneeType }).from(tasks).where(eq(tasks.id, task.id)).get();
    if (!now || now.status !== "todo" || now.assigneeType !== "ai") return;
    // 終わっていない前提がある委任は起こさない(起こしても着手できない)。最後の前提が終わった時に起こす
    if (hasOpenPrerequisite(task.id)) return;
    const webhook = process.env.DISPATCH_WEBHOOK_URL;
    if (webhook) {
      // 手を引いた委任の起こし直しは、同じタスクにつき1日1回まで(起動→手を引く→起動が、人間に見えないまま続いた)
      if (opts.reason === "unclaimed") {
        const db = getDb();
        const today = new Date().toLocaleDateString("sv-SE");
        const kind = "ai_dispatch_unclaimed";
        const sent = db
          .select({ id: notificationLog.id })
          .from(notificationLog)
          .where(and(eq(notificationLog.kind, kind), eq(notificationLog.taskId, task.id), eq(notificationLog.sentOn, today)))
          .get();
        if (sent) return;
        db.insert(notificationLog).values({ kind, taskId: task.id, sentOn: today, createdAt: new Date().toISOString() }).run();
      }
      await fetch(webhook, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(process.env.DISPATCH_WEBHOOK_SECRET
            ? { Authorization: `Bearer ${process.env.DISPATCH_WEBHOOK_SECRET}` }
            : {}),
        },
        body: JSON.stringify({
          event: "ai_task_ready",
          // 名指しと起こした理由も渡す(名指しの物まで別のセッションで起動していた)
          task: { id: task.id, seq: task.seq, title: task.title, assigneeId: task.assigneeId ?? null },
          ...(opts.reason ? { reason: opts.reason } : {}),
          briefingPath: `/api/tasks/${task.id}/briefing`,
        }),
        signal: AbortSignal.timeout(8000),
      });
      return;
    }

    if (actor === "human") return; // 本人の操作にはプッシュしない(webhookのみ)
    // クローン(#1261 の段3)の答えは、人間の代わりの操作。人間の答えと同じく、プッシュしない(答えたかはクローンの画面で見る)
    if (actor === "clone") return;
    // 秘書長(#1348)が任せた種類の振り分けを当てた時も、プッシュしない(通知は人間が選ぶ。当てた事はクローンの画面と札で見る)
    if (actor === "chief") return;
    if (!pushEnabled()) return;
    // 夜の0時〜朝7時は鳴らさない(#1748)。朝まで持たない(朝には、AI が拾って進めている事が多い。止まっていれば朝のリマインドに出る)
    if (nightHold()) return;
    // プッシュは同じタスクにつき1日1回まで
    const db = getDb();
    const today = new Date().toLocaleDateString("sv-SE");
    const kind = "ai_dispatch";
    const sent = db
      .select({ id: notificationLog.id })
      .from(notificationLog)
      .where(
        and(
          eq(notificationLog.kind, kind),
          eq(notificationLog.taskId, task.id),
          eq(notificationLog.sentOn, today)
        )
      )
      .get();
    if (sent) return;
    await sendPushToAll({
      title: "AI委任タスクが待機中",
      body: `#${task.seq} ${task.title}\nセッションに渡すと着手できます`,
      url: `/tasks/${task.id}`,
      tag: `ai-dispatch-${task.id}`,
    });
    db.insert(notificationLog)
      .values({ kind, taskId: task.id, sentOn: today, createdAt: new Date().toISOString() })
      .run();
  } catch (err) {
    console.error("dispatch failed:", err);
  }
}

/** 通知に出すAIの名前。呼び名(事業AI など)があればそれ、無ければ「AI <名前>」 */
function aiLabel(actor: string): string {
  return aiDisplayName(actor.replace(/^ai:/, ""), getAiAliases());
}

/** AI画面で開く。呼び名のあるAIだけ、AI画面に列がある(無ければタスクの画面) */
function threadUrl(taskId: string, actor: string): string {
  return actor.replace(/^ai:/, "") in getAiAliases() ? `/ai?task=${taskId}` : `/tasks/${taskId}`;
}

const firstLine = (text: string) => {
  const line = text.trim().split("\n").find((l) => l.trim()) ?? "";
  return line.length > 80 ? `${line.slice(0, 80)}…` : line;
};

/**
 * AIが報告を出した時に、人間へ知らせる(質問しか届かず、報告に気づけなかった)。
 * 報告は人間が「完了にする」を選ぶまで閉じないので、どれも知らせる(#268)。
 * 知らせ方は、まとめる(#646): 最初の1通はすぐ、続きは30分ごとに1通。夜の0時〜朝7時(#1748)と、画面を見ている最中は持っておく
 */
export function notifyDelivered(
  task: { id: string; seq: number | null; title: string },
  actor: string,
  report: string,
  opts: { answered?: boolean } = {}
): void {
  // 通知が使えるかは、notifyHuman が確かめる
  void notifyHuman("report", {
    title: opts.answered ? `💬 ${aiLabel(actor)} の答え(完了にするか選ぶ)` : `📦 ${aiLabel(actor)} の報告(完了にするか選ぶ)`,
    body: `#${task.seq} ${task.title}\n${firstLine(report)}`,
    url: threadUrl(task.id, actor),
    tag: `delivered-${task.id}`,
  }).catch(() => {});
}

/**
 * 人間のコメントにAIが返した時に、人間へ知らせる(add_comment は届かず、返事に気づけなかった)。
 * 同じタスクの返信は端末で1通にまとまる(tag が同じ)
 */
export function notifyReply(task: { id: string; seq: number | null; title: string }, actor: string, text: string): void {
  void notifyHuman("reply", {
    title: `💬 ${aiLabel(actor)} からの返信`,
    body: `#${task.seq} ${task.title}\n${firstLine(text)}`,
    url: threadUrl(task.id, actor),
    tag: `reply-${task.id}`,
  }).catch(() => {});
}

/**
 * 急ぎの知らせ(#877)を、人間の端末へすぐ送る。返信と違い、まとめず、見た事にして捨てない。
 * 知らせごとに tag を分け、ほかの通知や前の知らせに上書きされないようにする
 */
export function notifyAlert(alertId: number, task: { id: string; seq: number | null; title: string }, actor: string, text: string): void {
  void sendAlertNow({
    title: `🚨 急ぎ: ${aiLabel(actor)}`,
    body: `#${task.seq} ${task.title}\n${firstLine(text)}`,
    url: threadUrl(task.id, actor),
    tag: `alert-${alertId}`,
    sticky: true,
  }).catch(() => {});
}

/** 終わっていない前提(Done・Archive 以外)があるか */
function hasOpenPrerequisite(id: string): boolean {
  const db = getDb();
  const pre = db.select({ id: taskDeps.dependsOn }).from(taskDeps).where(eq(taskDeps.taskId, id)).all();
  if (pre.length === 0) return false;
  return db
    .select({ status: tasks.status, talk: tasks.talk })
    .from(tasks)
    .where(inArray(tasks.id, pre.map((p) => p.id)))
    .all()
    .some((t) => !settled(t));
}

/**
 * 前提が終わった(Done・Archive になった)時に、待っていたAI委任を起こす。
 * 前提が解けても状態は Todo のままなので、状態の変化では起きなかった
 */
export function dispatchDependents(id: string, actor?: string): void {
  const db = getDb();
  const ids = db.select({ id: taskDeps.taskId }).from(taskDeps).where(eq(taskDeps.dependsOn, id)).all().map((r) => r.id);
  if (ids.length === 0) return;
  for (const t of db.select().from(tasks).where(inArray(tasks.id, ids)).all()) {
    if (t.assigneeType !== "ai" || t.status !== "todo" || (t.waitingFor ?? "").trim()) continue;
    void dispatchAiTask(t as unknown as Task, actor);
  }
}
