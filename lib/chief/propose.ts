/**
 * 秘書長の作る順の3(#1348)の、具体提案。同じ今の詰まりを2回つついても動かない時に、秘書長が「A がよいと思う。次は B」と訳を出す。
 *
 * - クローンの回(lib/clone/run.ts の種類 propose)で Claude API を呼ぶ。費用の上限・止める訳・1回5ドルは、ほかの回と同じ
 * - 届け方: 秘書長の判断の札(#1336)を、受付の窓に出す(lib/chat/store.ts の addChiefJudgment)。
 *   人間は「そのとおり」か「違う」で答える。札は何も変えない。「違う」で書いた文は、あなたの言葉になる
 * - 出さない物: 趣味の計画(#1339)・本人だけの質問がある物・「あとで」・待ちにした物・他者待ち・「違う」と言われた詰まり
 * - 家族と決める事(#1339)は、Claude API を呼ばずに「家族に聞く」の札を出す。秘書長は家族の代わりに決めない
 * - 1つの詰まりに、動くまでの間に1枚だけ出す(答えていない札がある間も出さない)
 */
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { getTask, type Task } from "../tasks";
import { STATUS_LABEL_JA } from "../labels";
import { getAiAliases } from "../aliases";
import { aiDisplayName } from "../aiName";
import { runningPlans, type RunningPlan } from "../plans";
import { nowLabel } from "../chat/time";
import { decisionsSection } from "../clone/digest";
import { addChiefJudgment, type JudgmentCard } from "../chat/store";
import { checkLine } from "../chat/chief";
import { JUDGE_WHAT_MAX, JUDGE_WHY_MAX, PROPOSE_NEXT_MAX, PROPOSE_PICK_MAX } from "../clone/chiefRules";
import { listWants, noteLine, promptNotes, WEIGHT_LABEL } from "../clone/store";
import { activeBottlenecks, movedSince, ownerOf, resolveFinished, type Bottleneck } from "./bottleneck";
import { chiefStop, missingOf, nudgesOf, planTaskIds, unansweredNudges } from "./nudge";

/** 答えの無いつつきが、これだけたまったら提案する */
export const PROPOSE_AFTER_NUDGES = 2;
/** 提案の回に渡す、タスクの説明の長さ(字) */
export const PROPOSE_TEXT_READ = 1500;

/**
 * 家族と決める事の言葉。題名か説明にあれば、家族の事と見る。多めに見る向きにする
 * (外れても「家族に聞く」の札が出るだけで、何も変えない)。
 * 1字の言葉は、別の語に当たるので使わない。「夫」は工夫・大丈夫、「母」は分母・酵母、「父」は父兄、「弟」は弟子に当たる。
 * 2字以上の言葉で見る(夫婦・旦那・母親・父親・兄弟・姉妹 など)。「妻」「嫁」「娘」だけは1字で見て、当たる語を NOT_FAMILY で外す
 */
export const FAMILY_WORDS = [
  "家族", "妻", "夫婦", "旦那", "嫁", "子ども", "子供", "こども", "息子", "娘", "両親", "実家", "義父", "義母",
  "母親", "父親", "母さん", "父さん", "母の日", "父の日", "祖父", "祖母", "兄弟", "姉妹", "兄さん", "姉さん",
];
/** 家族の言葉を含むが、家族の事ではない語。見る前に消す */
export const NOT_FAMILY = ["姉妹店", "姉妹校", "姉妹都市", "姉妹品", "姉妹サイト", "姉妹誌", "兄弟子", "兄弟会社", "稲妻", "転嫁"];

export function familyMatter(t: Pick<Task, "title" | "description">): boolean {
  const s = NOT_FAMILY.reduce((acc, w) => acc.split(w).join("・"), `${t.title}\n${t.description ?? ""}`);
  return FAMILY_WORDS.some((w) => s.includes(w));
}

export interface ProposeTarget {
  b: Bottleneck;
  task: Task;
  plan: RunningPlan | null;
  family: boolean;
}

/** その詰まりへ、秘書長が最後に動いた後に出した判断の札(答えたか問わない)。答えていない札は、いつの物でも数える */
function proposedSince(b: Bottleneck): boolean {
  const since = movedSince(b);
  return !!getDb().get(
    sql`SELECT 1 AS n FROM chat_proposals WHERE kind = 'judgment' AND json_valid(changes) AND json_extract(changes, '$.bottleneckId') = ${b.id}
      AND (created_at > ${since} OR applied_at IS NULL) LIMIT 1`
  );
}

/**
 * 提案する詰まり(決めた順)。手を出さない訳(lib/chief/nudge.ts の chiefStop)が無く、最後に動いた後の答えの無いつつきが2回あり、
 * その後にまだ提案していない物
 */
export function proposeTargets(now = new Date(), plans: RunningPlan[] = runningPlans()): ProposeTarget[] {
  resolveFinished(now);
  const out: ProposeTarget[] = [];
  for (const b of activeBottlenecks()) {
    const task = getTask(b.taskId);
    if (chiefStop(b, task, planTaskIds(b, plans), now)) continue;
    if (unansweredNudges(b).length < PROPOSE_AFTER_NUDGES) continue;
    if (proposedSince(b)) continue;
    const plan = plans.find((p) => p.key === b.planKey) ?? plans.find((p) => p.steps.some((s) => s.id === b.taskId)) ?? null;
    out.push({ b, task: task!, plan, family: familyMatter(task!) });
  }
  return out;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** 札の「決める事」。#583「題名」の次の一手(80字まで) */
export function proposeWhat(t: Pick<Task, "seq" | "title">): string {
  const tail = "の次の一手";
  const head = `#${t.seq}「`;
  return `${head}${clip(t.title.replace(/\s+/g, " ").trim(), JUDGE_WHAT_MAX - head.length - tail.length - 1)}」${tail}`;
}

/** 家族と決める事の札。Claude API を呼ばずに出す(秘書長は家族の代わりに決めない。#1339) */
export function familyCard(t: Pick<Task, "seq" | "title">): JudgmentCard {
  return { what: proposeWhat(t), pick: "家族に聞く", why: "家族と決める事は、秘書が代わりに決めない(#1339)" };
}

/** 家族と決める事の詰まりに、「家族に聞く」の札を出す(毎時の仕事から。費用を使わない)。出した札の番号を返す */
export function proposeFamilyCards(now = new Date(), plans: RunningPlan[] = runningPlans()): number[] {
  return proposeTargets(now, plans)
    .filter((t) => t.family)
    .map((t) => addChiefJudgment(familyCard(t.task), { bottleneckId: t.b.id, taskId: t.task.id }, now));
}

/** Claude API で提案する詰まり(家族の事は入れない) */
export function modelTargets(now = new Date(), plans: RunningPlan[] = runningPlans()): ProposeTarget[] {
  return proposeTargets(now, plans).filter((t) => !t.family);
}

const comments = (taskId: string) =>
  getDb()
    .all<{ actor: string; detail: string | null; created_at: string }>(
      sql`SELECT actor, detail, created_at FROM activity_log WHERE task_id = ${taskId} AND action = 'comment' ORDER BY id DESC LIMIT 6`
    )
    .map((c) => {
      let text = "";
      try {
        text = String((JSON.parse(c.detail ?? "{}") as { text?: unknown }).text ?? "");
      } catch {
        // 読めないコメントは飛ばす
      }
      return { actor: c.actor, text: text.replace(/\s+/g, " ").trim(), at: c.created_at };
    })
    .filter((c) => c.text);

const who = (actor: string, aliases: Record<string, string>) =>
  actor === "human" ? "人間" : actor === "chief" ? "あなた(つつき)" : actor === "system" ? "アプリ" : aiDisplayName(actor.replace(/^ai:/, ""), aliases);

/** 提案の回の最初の発言。詰まりのタスク・計画の段・つついた事・やりたい事・自分の決まりを渡す */
export function proposeContext(now: Date, t: ProposeTarget): string {
  const aliases = getAiAliases();
  const task = t.task;
  const owner = ownerOf(task);
  const assignee = task.assigneeType === "ai" ? (task.assigneeId ? (aliases[task.assigneeId] ?? "AI") : "AI(名指しなし)") : "人間";
  const missing = missingOf(task, now.toLocaleDateString("sv-SE"));
  const nudges = nudgesOf(t.b.id).slice(0, 5);
  const decided = listWants("decided");
  const notes = promptNotes();
  const list = (items: string[], empty: string) => (items.length ? items.map((s) => `- ${s}`).join("\n") : empty);
  return [
    `【アプリ】今は ${nowLabel(now)} です。今の詰まりへ、具体的な提案を1つ作る回です。`,
    "",
    "## 今の詰まり",
    `計画「${t.b.planTitle}」の #${task.seq}「${task.title}」`,
    `- 状態: ${STATUS_LABEL_JA[task.status] ?? task.status} / 担当: ${assignee} / 次に動くのは: ${owner === "ai" ? "AI" : "人間"}`,
    ...(task.dueDate ? [`- 期限: ${task.dueDate}`] : []),
    ...(task.scheduledDate ? [`- 予定日: ${task.scheduledDate}`] : []),
    `- 人間が詰まりに決めた: ${nowLabel(new Date(t.b.setAt))} / 最後に動いた: ${nowLabel(new Date(movedSince(t.b)))}`,
    `- 答えの無いつつき: ${unansweredNudges(t.b).length}回`,
    `- 足りない物: ${missing.length ? missing.map((m) => m.label).join("・") : "(ありません)"}`,
    "",
    "## 説明",
    clip((task.description ?? "").trim() || "(説明はありません)", PROPOSE_TEXT_READ),
    ...(task.acceptance ? ["", "## 終わりの条件", clip(task.acceptance, 300)] : []),
    ...(task.steps.length ? ["", "## 手順", task.steps.map((s, i) => `${i + 1}. ${s}`).join("\n")] : []),
    "",
    "## 新しいコメント(新しい順)",
    list(
      comments(task.id).map((c) => `${nowLabel(new Date(c.at))} ${who(c.actor, aliases)}: ${clip(c.text, 300)}`),
      "(ありません)"
    ),
    "",
    "## 計画の段(段の順)",
    list(
      (t.plan?.steps ?? []).map((s) => `#${s.seq ?? "?"} ${s.title}(${STATUS_LABEL_JA[s.status] ?? s.status}${s.blocked ? "・前提待ち" : ""})${s.id === task.id ? " ← 今の詰まり" : ""}`),
      "(計画が見つかりませんでした)"
    ),
    "",
    `## つついた記録(新しい順に${nudges.length}件)`,
    list(
      nudges.map((n) => `${nowLabel(new Date(n.at))} ${n.owner === "ai" ? "AI にコメントした" : "人間の画面に出した"}: ${n.line}`),
      "(ありません)"
    ),
    "",
    `## 決めたやりたい事(人間が決めた物。${decided.length}件)`,
    list(
      decided.map((w) => `${WEIGHT_LABEL[w.weight]}: ${w.text}`),
      "(まだありません)"
    ),
    "",
    `## 自分の決まり(人間が採った物。必ず従う。${notes.length}件)`,
    list(notes.map(noteLine), "(ありません)"),
    "",
    decisionsSection(now),
  ].join("\n");
}

/**
 * 提案の道具(propose_next)の答えを確かめて、判断の札にする。形の違う物は、直して出し直すよう返す。
 * 札の「選ぶ物」は「A。次は B」の1行。お金の額・秘密・2行は断る(判断の札と同じ確かめ)
 */
export function acceptProposal(input: unknown, t: ProposeTarget, now = new Date()): { content: string; isError: boolean; done: boolean; cardId?: number } {
  const f = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  let card: JudgmentCard;
  try {
    const pick = checkLine(f.pick, "よいと思う物(pick)", PROPOSE_PICK_MAX).replace(/[。.]$/, "");
    const next = checkLine(f.next, "次の一手(next)", PROPOSE_NEXT_MAX).replace(/[。.]$/, "");
    card = { what: proposeWhat(t.task), pick: `${pick}。次は ${next}`, why: checkLine(f.why, "訳(why)", JUDGE_WHY_MAX) };
  } catch (e) {
    return { content: `${e instanceof Error ? e.message : "形が違います"} 直して、propose_next をもう一度呼んでください。`, isError: true, done: false };
  }
  const cardId = addChiefJudgment(card, { bottleneckId: t.b.id, taskId: t.task.id }, now);
  return { content: "受け取りました。あなたの判断の札として、窓に出します。", isError: false, done: true, cardId };
}
