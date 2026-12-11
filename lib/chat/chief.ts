/**
 * 秘書長(#1336)の、受付の側。受付が秘書長を兼ねる形で作る(#1337 の作る順の1。人間が質問617で選んだ)。
 * 秘書長の判断の物差しは、クローン(#1261)の表。決めたやりたい事と、採った決まり。
 *
 * - get_mind: 物差しを読む。決めたやりたい事(重み)と、採った決まり(出どころ)。あなたの言葉を先に出す
 * - propose_note: 覚える札。人間が判断の決まりや好みを言った時に出す。押すと、人間の言葉として、すぐ採った決まりになる
 *   (クローンが出す決まりの案と違い、クローンの画面で採る手間は要らない。人間が自分で言った事のため)
 * - propose_judgment: 秘書長の判断の札。人間ならどう決めるかは、文でなくこの札で言う。人間は「そのとおり」「違う」で答える。
 *   札は何も変えない。「違う」で書いた「本当はどうするか」は、採った決まりになる
 *
 * 道具の定義は lib/chat/tools.ts の CHAT_TOOLS にある(一覧は1つにする)。動かすのはここ。
 * クローンの表(lib/clone/store.ts)は lib/chat/tools.ts の題名の比べ方を読むので、chat/tools からクローンを読むと輪になる。
 * 受付の話しかけ(lib/chat/turn.ts)は、runReceptionTool で、ここと lib/chat/tools.ts の両方を動かす
 */
import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "../db";
import { getTask, ValidationError } from "../tasks";
import { runChatTool, type ToolContext, type ToolOutcome } from "./tools";
import { assigneeLabel, judgmentState, priorityText, type JudgmentCard, type JudgmentState, type NoteCard, type OrderItem, type RouteTo } from "./store";
import { applyChiefCard, chiefKindEnabled, orderRefusal, routeRefusal } from "../chief/cards";
import {
  CHIEF_WHY_MAX,
  hasSecret,
  isHumanWords,
  JUDGE_PICK_MAX,
  JUDGE_WHAT_MAX,
  JUDGE_WHY_MAX,
  NOTE_SOURCE_LABEL,
  NOTE_TEXT_MAX,
  NOTE_WHY_MAX,
  ORDER_ITEMS_MAX,
} from "../clone/chiefRules";
import { addHumanNote, getNote, hasMoney, listNotes, listWants, oneLine, promptNotes, WEIGHT_LABEL, wantKey, type Note } from "../clone/store";

/** 秘書長の道具の名前。lib/chat/tools.ts ではなく、ここで動かす(振り分けと順番の札は #1348) */
export const CHIEF_TOOL_NAMES: ReadonlySet<string> = new Set(["get_mind", "propose_judgment", "propose_note", "propose_order", "propose_route"]);

/** 「違う」の時に人間が書く「本当はどうするか」の長さの上限(字)。決まりにする時も切らない(あなたの言葉は400字まで) */
export const JUDGE_ANSWER_MAX = 300;

/**
 * get_mind の返事の長さの上限(字)。人間の言葉を切らないよう、ほかの読む道具(2万字)より大きくした。
 * あなたの言葉40件(1件400字と訳)とクローンの決まり20件で、多くて2万5千字ほど。これは止めの網で、ふつうは届かない
 */
export const MIND_TEXT_MAX = 60_000;

/** 受付の道具を1つ動かす。秘書長の道具はここで、ほかは lib/chat/tools.ts で動かす */
export async function runReceptionTool(name: string, input: unknown, ctx: ToolContext = {}): Promise<ToolOutcome> {
  if (!CHIEF_TOOL_NAMES.has(name)) return runChatTool(name, input, ctx);
  try {
    if (name === "get_mind") return { content: mindText(), isError: false };
    if (name === "propose_note") return proposeNote(input, ctx);
    if (name === "propose_route") return proposeRoute(input, ctx);
    if (name === "propose_order") return proposeOrder(input, ctx);
    return proposeJudgment(input, ctx);
  } catch (e) {
    return { content: e instanceof Error ? e.message : "読めませんでした。", isError: true };
  }
}

// ---- get_mind ----

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** 決まりの1行(出どころの名前つき)。あなたの言葉には、訳も添える(判断の「違う」の訳には、何の判断かが入る) */
function mindNoteLine(n: Note): string {
  if (isHumanWords(n.source)) return `【あなたの言葉・${NOTE_SOURCE_LABEL[n.source]}】${n.text}(${n.why})`;
  return `【${NOTE_SOURCE_LABEL.clone}・人間が採った】${n.text}`;
}

/** 秘書長の物差し。決めたやりたい事(重みの順)と、採った決まり(あなたの言葉が先) */
export function mindText(): string {
  const wants = listWants("decided");
  const notes = promptNotes();
  const lines = [
    "秘書長の物差し(人間のクローンの表)。人間ならどう決めるかは、これに合わせて propose_judgment の札で示す。",
    "「あなたの言葉」は、人間が自分で言った事。クローンの決まりより重く見る。食い違う時は「あなたの言葉」に従う。",
    "",
    `## 人間が決めたやりたい事(${wants.length}件。重みの順)`,
    ...(wants.length ? wants.map((w) => `- ${WEIGHT_LABEL[w.weight]}: ${w.text}`) : ["(まだありません)"]),
    "",
    `## 覚えている事(採った決まり。あなたの言葉が先。${notes.length}件)`,
    ...(notes.length ? notes.map((n) => `- ${mindNoteLine(n)}`) : ["(まだありません)"]),
  ];
  if (wants.length === 0 && notes.length === 0) {
    lines.push("", "物差しがまだ空です。人間ならどう決めるかを推し量らず、人間に聞いてください。");
  }
  const text = lines.join("\n");
  return text.length > MIND_TEXT_MAX ? `${text.slice(0, MIND_TEXT_MAX)}…` : text;
}

// ---- 札の中身を確かめる ----

/** 1行・長さ・お金の額・秘密を確かめる。よければ前後の空白を除いた文。今の詰まりへの提案(#1348)も使う */
export function checkLine(raw: unknown, label: string, max: number): string {
  const t = typeof raw === "string" ? raw.trim() : "";
  if (!t) throw new ValidationError(`${label}を書いてください。`);
  if (/[\r\n]/.test(t)) throw new ValidationError(`${label}は1行で書いてください。`);
  if (t.length > max) throw new ValidationError(`${label}は${max}字までです(今 ${t.length}字)。`);
  if (hasMoney(t)) throw new ValidationError(`${label}にお金の額を書かないでください(家計の金額を写さない決まり)。`);
  if (hasSecret(t)) throw new ValidationError(`${label}に、パスワード・カード番号・口座番号・鍵を書かないでください。`);
  return t;
}

/** 道具の入力の欄。無い欄は、空の欄として「書いてください」と返す(どの欄かが受付に分かるように) */
const fields = (input: unknown) => (input && typeof input === "object" ? (input as Record<string, unknown>) : {});

/**
 * 覚える札(propose_note)。同じ文の決まりがあなたの言葉で採ってある時・同じ文の札をこの返事かこの話でまだ押されずに出している時は断る。
 * 断る時は、受付が直して出し直せるように訳を返す
 */
function proposeNote(input: unknown, ctx: ToolContext): ToolOutcome {
  const no = (why: string): ToolOutcome => ({ content: `覚える札を出せませんでした。${why}`, isError: true });
  const f = fields(input);
  let note: NoteCard;
  try {
    note = { text: checkLine(f.text, "覚える文(text)", NOTE_TEXT_MAX), why: checkLine(f.why, "訳(why)", NOTE_WHY_MAX) };
  } catch (e) {
    return no(e instanceof Error ? e.message : "");
  }
  const key = wantKey(note.text);
  if (ctx.earlier?.some((o) => o.note && wantKey(o.note.text) === key)) return no("同じ文の覚える札を、この返事でもう出しています。1つの決まりに1枚にしてください。");
  if (ctx.conversationId !== undefined) {
    const cards = getDb().all<{ title: string }>(
      sql`SELECT title FROM chat_proposals WHERE conversation_id = ${ctx.conversationId} AND kind = 'note' AND applied_at IS NULL AND dismissed_at IS NULL`
    );
    if (cards.some((c) => wantKey(c.title) === key)) return no("同じ文の覚える札を、この話でもう出しています(まだ押されていません)。出し直さず、人間が押すのを待ってください。");
  }
  // あなたの言葉で覚えている物は断る。クローンの決まりと同じ文なら出す(押すと、人間が確かめた事として出どころを替える)
  const twin = listNotes("adopted", 1000).find((n) => wantKey(n.text) === key && isHumanWords(n.source));
  if (twin) return no(`もう覚えています(「${clip(twin.text, 60)}」)。同じ札は出しません。`);
  return { content: "覚える札を出しました。人間が押すと覚えます。まだ覚えていません。", isError: false, note };
}

/**
 * 秘書長の判断の札(propose_judgment)。同じ事の判断の札を、この返事かこの話でまだ答えの無いまま出している時は断る
 */
function proposeJudgment(input: unknown, ctx: ToolContext): ToolOutcome {
  const no = (why: string): ToolOutcome => ({ content: `秘書長の判断の札を出せませんでした。${why}`, isError: true });
  const f = fields(input);
  let card: JudgmentCard;
  try {
    card = {
      what: checkLine(f.what, "決める事(what)", JUDGE_WHAT_MAX),
      pick: checkLine(f.pick, "選ぶ物(pick)", JUDGE_PICK_MAX),
      why: checkLine(f.why, "訳(why)", JUDGE_WHY_MAX),
    };
  } catch (e) {
    return no(e instanceof Error ? e.message : "");
  }
  const key = wantKey(card.what);
  if (ctx.earlier?.some((o) => o.judgment && wantKey(o.judgment.what) === key)) return no("同じ事の判断の札を、この返事でもう出しています。1つの事に1枚にしてください。");
  if (ctx.conversationId !== undefined) {
    const cards = getDb().all<{ title: string; changes: string | null }>(
      sql`SELECT title, changes FROM chat_proposals WHERE conversation_id = ${ctx.conversationId} AND kind = 'judgment' AND applied_at IS NULL`
    );
    if (cards.some((c) => wantKey(c.title) === key)) return no("同じ事の判断の札を、この話でもう出しています(まだ答えがありません)。人間の答えを待ってください。");
  }
  return { content: "秘書長の判断の札を出しました。人間が「そのとおり」か「違う」で答えます。札は何も変えません。", isError: false, judgment: card };
}

// ---- 振り分けと順番の札(#1348) ----

const RouteInput = z.object({ seq: z.number().int().positive(), assignee: z.enum(["business", "private", "dev"]), why: z.unknown() });
const OrderInput = z.object({
  items: z
    .array(z.object({ seq: z.number().int().positive(), priority: z.number().int().min(0).max(3) }))
    .min(1)
    .max(ORDER_ITEMS_MAX),
  why: z.unknown(),
});

const taskBySeq = (seq: number) => {
  const r = getDb().get<{ id: string }>(sql`SELECT id FROM tasks WHERE seq = ${seq}`);
  return r ? getTask(r.id) : null;
};

/**
 * 振り分けの札(propose_route)。Inbox の物か、担当の AI が決まっていない物だけを渡す(lib/chief/cards.ts の routeRefusal)。
 * 同じタスクの振り分けの札を、この返事かこの話でまだ答えの無いまま出している時は断る
 */
function proposeRoute(input: unknown, ctx: ToolContext): ToolOutcome {
  const no = (why: string): ToolOutcome => ({ content: `振り分けの札を出せませんでした。${why}`, isError: true });
  const p = RouteInput.safeParse(input);
  if (!p.success) return no(`入力が決まりと違います: ${p.error.issues.map((i) => i.path.join(".")).join(", ")}`);
  const task = taskBySeq(p.data.seq);
  const refusal = routeRefusal(task);
  if (refusal) return no(`#${p.data.seq}: ${refusal}。`);
  let why: string;
  try {
    why = checkLine(p.data.why, "訳(why)", CHIEF_WHY_MAX);
  } catch (e) {
    return no(e instanceof Error ? e.message : "");
  }
  const t = task!;
  if (ctx.earlier?.some((o) => o.route && o.route.taskId === t.id)) return no("同じタスクの振り分けの札を、この返事でもう出しています。");
  if (ctx.conversationId !== undefined) {
    const same = getDb().get(
      sql`SELECT 1 AS n FROM chat_proposals WHERE conversation_id = ${ctx.conversationId} AND kind = 'route' AND target_task_id = ${t.id} AND applied_at IS NULL
        AND (NOT json_valid(changes) OR json_extract(changes, '$.stale') IS NULL) LIMIT 1`
    );
    if (same) return no("同じタスクの振り分けの札を、この話でもう出しています(まだ答えがありません)。人間の答えを待ってください。");
  }
  const to = p.data.assignee as RouteTo;
  const route = {
    taskId: t.id,
    seq: t.seq ?? p.data.seq,
    title: t.title,
    to,
    from: { assigneeType: t.assigneeType, assigneeId: t.assigneeId, status: t.status, project: t.project },
    why,
  };
  // 任されている時も、ここでは「渡した」と言わない。札を残した後に当て、当てた結果で答えを書き直す(directResult)
  return {
    content: `振り分けの札を出しました(#${route.seq} → ${assigneeLabel(to)})。人間が「このとおりにする」を押すと渡します。まだ渡していません。`,
    isError: false,
    route,
    ...(chiefKindEnabled("route") ? { direct: true } : {}),
  };
}

/**
 * 順番の札(propose_order)。AI の担当で、終わっていないタスクだけ。同じ番号が2回ある・今と同じ優先度だけの札は断る
 */
function proposeOrder(input: unknown, ctx: ToolContext): ToolOutcome {
  const no = (why: string): ToolOutcome => ({ content: `順番の札を出せませんでした。${why}`, isError: true });
  const p = OrderInput.safeParse(input);
  if (!p.success) return no(`入力が決まりと違います: ${p.error.issues.map((i) => i.path.join(".")).join(", ")}。items は1〜${ORDER_ITEMS_MAX}件、priority は0〜3です。`);
  const seqs = p.data.items.map((i) => i.seq);
  const twice = [...new Set(seqs.filter((seq, i) => seqs.indexOf(seq) !== i))];
  if (twice.length) return no(`同じ番号が2回あります: ${twice.map((seq) => `#${seq}`).join("・")}。`);
  const items: OrderItem[] = [];
  for (const i of p.data.items) {
    const t = taskBySeq(i.seq);
    const refusal = orderRefusal(t);
    if (refusal) return no(`#${i.seq}: ${refusal}。外して出し直してください。`);
    items.push({ taskId: t!.id, seq: t!.seq ?? i.seq, title: t!.title, from: t!.priority, to: i.priority });
  }
  if (items.every((i) => i.from === i.to)) return no("どの行も、今と同じ優先度です。変わる所がありません。");
  let why: string;
  try {
    why = checkLine(p.data.why, "訳(why)", CHIEF_WHY_MAX);
  } catch (e) {
    return no(e instanceof Error ? e.message : "");
  }
  const key = (list: { seq: number; to: number }[]) => JSON.stringify(list.map((i) => [i.seq, i.to]).sort((a, b) => a[0] - b[0]));
  const mine = key(items);
  if (ctx.earlier?.some((o) => o.order && key(o.order.items) === mine)) return no("同じ中身の順番の札を、この返事でもう出しています。");
  if (ctx.conversationId !== undefined) {
    const cards = getDb().all<{ changes: string | null }>(sql`SELECT changes FROM chat_proposals WHERE conversation_id = ${ctx.conversationId} AND kind = 'order' AND applied_at IS NULL`);
    if (cards.some((c) => key((JSON.parse(c.changes ?? "{}") as { items?: OrderItem[] }).items ?? []) === mine)) {
      return no("同じ中身の順番の札を、この話でもう出しています(まだ答えがありません)。人間の答えを待ってください。");
    }
  }
  const order = { items, why };
  return {
    content: `順番の札を出しました(${orderRows(items)})。人間が「このとおりにする」を押すと変わります。まだ変えていません。`,
    isError: false,
    order,
    ...(chiefKindEnabled("order") ? { direct: true } : {}),
  };
}

const orderRows = (items: OrderItem[]) => items.map((i) => `#${i.seq} ${priorityText(i.from)} → ${priorityText(i.to)}`).join("・");

/**
 * 任された種類の札(direct)を、秘書長として当て、道具の答えを返す(#1348)。lib/chat/turn.ts が、札を残した直後・
 * 道具の答えを残す前に呼ぶ。当てられなかった時は、当てていない事とその訳を答え、札は人間が押せるまま残す
 */
export function applyDirect(id: number, out: Pick<ToolOutcome, "route" | "order">, now: Date): string {
  try {
    const done = applyChiefCard(id, "chief", undefined, now);
    return directResult(out, null, done.skipped ?? 0);
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    console.error("chat: chief card not applied", why);
    return directResult(out, why, 0);
  }
}

/** 任された札を当てた後の、道具の答え。failed は当てられなかった訳(当てた時は null) */
export function directResult(out: Pick<ToolOutcome, "route" | "order">, failed: string | null, skipped: number): string {
  if (out.route) {
    const r = out.route;
    const label = assigneeLabel(r.to);
    return failed === null
      ? `振り分けは人間に任されているので、秘書長として #${r.seq} を${label}に渡しました。札に「秘書長が決めた」と出ます。人間は「違う」で戻せます。`
      : `振り分けは人間に任されていますが、#${r.seq} を${label}に渡せませんでした(${failed})。まだ渡していません。札のまま人間に残します。人間が「このとおりにする」を押すと渡します。`;
  }
  const rows = orderRows(out.order?.items ?? []);
  if (failed !== null) {
    return `順番決めは人間に任されていますが、当てられませんでした(${failed})。まだ変えていません。札のまま人間に残します(${rows})。人間が「このとおりにする」を押すと変わります。`;
  }
  const skip = skipped > 0 ? `${skipped}行は、AI の担当でなくなったか終わったので飛ばしました。` : "";
  return `順番決めは人間に任されているので、秘書長として当てました(${rows})。${skip}札に「秘書長が決めた」と出ます。人間は「違う」で戻せます。`;
}

// ---- 人間が札を押した ----

type Row = { id: number; kind: string; title: string; description: string | null; changes: string | null; applied_at: string | null; dismissed_at: string | null };
const row = (id: number) => getDb().get<Row>(sql`SELECT id, kind, title, description, changes, applied_at, dismissed_at FROM chat_proposals WHERE id = ${id}`);

/**
 * 覚える札を押した(人間が覚える)。人間の言葉として、すぐ採った決まりにする(出どころ chat。元の札の番号を残す)。
 * 押し直しても、二度は作らない(覚えた決まりを返す)。外した札は覚えない
 */
export function saveNoteFromProposal(id: number, now = new Date()): Note {
  const db = getDb();
  return db.transaction(() => {
    const p = row(id);
    if (!p || p.kind !== "note") throw new ValidationError("覚える札が見つかりません");
    if (p.dismissed_at) throw new ValidationError("外した札です");
    if (p.applied_at) {
      const noteId = (JSON.parse(p.changes ?? "{}") as { noteId?: number }).noteId;
      const saved = noteId ? getNote(noteId) : null;
      if (saved) return saved;
      throw new ValidationError("この札の決まりが見つかりません");
    }
    const note = addHumanNote(p.title, p.description ?? "", "chat", p.id, now);
    db.run(sql`UPDATE chat_proposals SET applied_at = ${now.toISOString()}, told_at = NULL, changes = ${JSON.stringify({ noteId: note.id })} WHERE id = ${id}`);
    return note;
  });
}

/** 判断の札の changes のうち、秘書長がアプリから出した印(#1348)だけ。ほかの札は空 */
function chiefKeep(changes: string | null): Record<string, unknown> {
  try {
    const v = JSON.parse(changes ?? "{}") as Record<string, unknown>;
    return v.source === "chief" ? { source: v.source, bottleneckId: v.bottleneckId, taskId: v.taskId } : {};
  } catch {
    return {};
  }
}

export interface JudgmentView {
  id: number;
  what: string;
  pick: string;
  why: string;
  verdict: "agreed" | "differed";
  answer: string | null;
  note: Note | null;
}

/**
 * 秘書長の判断の札に答えた。agree = 「そのとおり」、differ = 「違う」(text は「本当はどうするか」。書かなくてもよい)。
 * 「違う」で書いた時は、その文を切らずに採った決まりにする(出どころ judgment。訳は「秘書長の判断「…」と違った」)。
 * 書いた文に秘密らしき物があれば断る(お金の額は断らない)。
 * 答えるのは1回だけ。札はタスクを変えない
 */
export function answerJudgment(id: number, verdict: unknown, text: unknown, now = new Date()): JudgmentView {
  const db = getDb();
  return db.transaction(() => {
    const p = row(id);
    if (!p || p.kind !== "judgment") throw new ValidationError("秘書長の判断の札が見つかりません");
    if (verdict !== "agree" && verdict !== "differ") throw new ValidationError("答えは agree(そのとおり)か differ(違う)です");
    const st = judgmentState(p.changes);
    if (st.verdict) throw new ValidationError("この判断には、もう答えてあります");
    const pick = p.description ?? "";
    let next: JudgmentState;
    let note: Note | null = null;
    if (verdict === "agree") next = { why: st.why, verdict: "agreed", answer: null, noteId: null };
    else {
      const answer = typeof text === "string" ? oneLine(text) : "";
      if (answer.length > JUDGE_ANSWER_MAX) throw new ValidationError(`「本当はどうするか」は${JUDGE_ANSWER_MAX}字までです`);
      // 書いた文は決まりになり、Claude に送る。秘密は断る。お金の額は断らない(人間の決め方の言葉のため)
      if (hasSecret(answer)) {
        throw new ValidationError("パスワード・カード番号・口座番号・鍵らしき物があります。決まりは Claude に送るので、残せません。その所を消して、書き直してください");
      }
      // 訳の「…」には、何の判断で何を選んだかを入れる(決まりの文だけでは、何の話か分からない事があるため)
      if (answer) note = addHumanNote(answer, `秘書長の判断「${clip(`${p.title} → ${pick}`, NOTE_WHY_MAX - 13)}」と違った`, "judgment", p.id, now);
      next = { why: st.why, verdict: "differed", answer: answer || null, noteId: note?.id ?? null };
    }
    // 秘書長がアプリから出した札(#1348)の印(source・bottleneckId・taskId)は、答えた後も残す(同じ詰まりに2枚目を出さないため)
    db.run(sql`UPDATE chat_proposals SET applied_at = ${now.toISOString()}, told_at = NULL, changes = ${JSON.stringify({ ...chiefKeep(p.changes), ...next })} WHERE id = ${id}`);
    return { id, what: p.title, pick, why: st.why, verdict: next.verdict!, answer: next.answer ?? null, note };
  });
}
