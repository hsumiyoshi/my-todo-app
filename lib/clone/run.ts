/**
 * クローン(#1261)の回を動かす。段1では、やりたい事の表の案を作る(wants)と、週のふり返り(review)の2つ。
 *
 * - 受付(#1156)と同じく、my-todo のサーバーが Claude API を呼ぶ。モデルは受付と同じ(CHAT_MODEL)。考える量は high
 * - 費用は受付と同じ chat_usage に source = 'clone' で残す。月の上限(既定200ドル)は受付と合わせて数える
 * - 一度に動く回は1つだけ(lib/clone/store.ts の claimRun)。鍵が無い時と、上限に近い時は動かさずに残す(skipped)
 * - 週に1回: ふり返り → 表を見直す。毎時の仕事(lib/reminderJob.ts)・サーバーの中の1時間ごとのタイマー・
 *   画面を開いた時(GET /api/clone)の3つで、時が来たかを確かめる。テストの中では自分からは動かない
 * - 人間が「表を見直す」を押した時は、表を見直す回だけを動かす
 * - クローンが書くのは、案(clone_wants・clone_notes)と記録(clone_runs・chat_usage)だけ。タスク・コメント・質問には書かない
 */
import { chatApiKey } from "../chat/settings";
import { costOf, monthSpend, recordUsage, spendSince } from "../chat/cost";
import { CHAT_BETAS, CHAT_MODEL, echoable, friendlyError, sdkCall, type ModelCall, type ModelReply } from "../chat/turn";
import { nowLabel } from "../chat/time";
import type { ApiMessage } from "../chat/store";
import { CLONE_REVIEW_SYSTEM, CLONE_WANTS_SYSTEM } from "./prompt";
import { PROPOSE_NOTES, PROPOSE_WANTS, READ_TOOL_NAMES, REVIEW_TOOLS, runCloneRead, WANTS_TOOLS } from "./tools";
import {
  ADOPTED_NOTES_READ,
  addRunCost,
  claimRun,
  EDITS_READ,
  finishRun,
  lastReview,
  lastRun,
  listNotes,
  listWants,
  proposeNotes,
  proposeWants,
  recentEdits,
  recentRejected,
  recordSkip,
  runningRun,
  setLiveRun,
  SUMMARY_MAX,
  WEIGHT_LABEL,
  wantStats,
  type CloneRun,
  type ProposeOutcome,
  type ReviewStats,
  type RunKind,
  type Want,
  type WantStats,
} from "./store";

export const CLONE_EFFORT = "high" as const;
/** 1回の呼び出しの出力の上限(考える分も含む)。考える量が多いので、受付より大きくする */
export const CLONE_MAX_TOKENS = 32000;
/** 1回の呼び出しを待つ時間(ミリ秒) */
export const CLONE_TIMEOUT_MS = 600_000;
/** 1回に使える読む道具の数 */
export const CLONE_MAX_READS = 20;
/** 1回に API を呼ぶ数の上限(読む道具20回と、案を出す1回と、促し直しの分) */
export const CLONE_MAX_CALLS = 24;
/**
 * 1回で使う額の上限(ドル)。月の合計にこれを足して上限を越えるなら、動かさない。
 * 動いている回も、使った額がこれに届いたら、次を呼ばずに止める(止めないと、上限の手前で始めた回が月の上限を越えうる)
 */
export const CLONE_RESERVE_USD = 5;
/** 週に1回 */
export const WEEK_MS = 7 * 86_400_000;
/** 失敗した・止めた後に、週の回を試し直すまでの時間 */
export const RETRY_MS = 24 * 3_600_000;
/** 時が来たかを確かめる、サーバーの中のタイマーの間隔 */
export const TIMER_MS = 3_600_000;

export class CloneBusyError extends Error {}
/** 回の途中で、続けられなくなった(断られた・案が来ない・切れた) */
class CloneRunError extends Error {}

let callForTest: ModelCall | null = null;
/** テストだけが使う。null で本物に戻す */
export function setCloneModelForTest(f: ModelCall | null): void {
  callForTest = f;
}

/** 動かさない訳。動かせるなら null */
export function skipReason(now = new Date()): string | null {
  if (!callForTest && !chatApiKey()) return "API の鍵がありません。受付の設定で鍵を入れると動きます";
  const s = monthSpend(now);
  if (s.usd + CLONE_RESERVE_USD > s.cap) return `今月の上限(${s.cap}ドル)に近いので止めました。来月の1日に戻ります`;
  return null;
}

/** 送る形。決まり文と道具は回の中で変えない(キャッシュが効く)。伸びていく話の終わりにも自動でキャッシュを置く */
export function cloneParams(system: string, tools: unknown[], messages: ApiMessage[]): Record<string, unknown> {
  return {
    model: CHAT_MODEL,
    max_tokens: CLONE_MAX_TOKENS,
    betas: CHAT_BETAS,
    fallbacks: "default",
    thinking: { type: "adaptive", block_binding: { prefix_mismatch_behavior: "drop_block" } },
    output_config: { effort: CLONE_EFFORT },
    cache_control: { type: "ephemeral" },
    system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
    tools,
    messages,
  };
}

type ToolUse = { type: "tool_use"; id: string; name: string; input: unknown };
interface FinalOutcome {
  content: string;
  isError: boolean;
  /** 受け取った。回を終える */
  done: boolean;
}
interface LoopOpts {
  run: CloneRun;
  system: string;
  tools: { name: string }[];
  first: string;
  final: string;
  onFinal: (input: unknown, at: Date) => FinalOutcome;
  clock: () => Date;
}

/**
 * 道具を使いながら、案を出す道具(final)が来るまで呼ぶ。読む道具は CLONE_MAX_READS 回まで。
 * 道具を使わずに終えた時は、一度だけ促す。それでも来なければ、回を失敗にする
 */
async function toolLoop(o: LoopOpts): Promise<{ reads: number }> {
  const call = callForTest ?? sdkCall(chatApiKey() ?? "", CLONE_TIMEOUT_MS);
  const names = new Set(o.tools.map((t) => t.name));
  const messages: ApiMessage[] = [{ role: "user", content: [{ type: "text", text: o.first }] }];
  let reads = 0;
  let nudged = false;
  let spent = 0;
  for (let calls = 0; calls < CLONE_MAX_CALLS; calls++) {
    if (spent >= CLONE_RESERVE_USD) throw new CloneRunError(`1回の上限(${CLONE_RESERVE_USD}ドル)に届いたので、途中で止めました`);
    const reply: ModelReply = await call(cloneParams(o.system, o.tools, messages), { text: () => {}, tool: () => {} });
    const { usd, tokens } = costOf(reply.usage, CHAT_MODEL, reply.model);
    recordUsage({ at: o.clock().toISOString(), conversationId: null, model: reply.model || CHAT_MODEL, tokens, usd, source: "clone" });
    addRunCost(o.run.id, usd);
    spent += usd;
    if (reply.stop_reason === "refusal") throw new CloneRunError("Claude がこの回に答えませんでした(安全の決まりで断りました)");
    const content = echoable(reply.content);
    const uses = content.filter((b): b is ToolUse => (b as { type?: string })?.type === "tool_use");
    if (reply.stop_reason === "max_tokens" && uses.length > 0) throw new CloneRunError("返事が長くなりすぎて切れました");
    messages.push({ role: "assistant", content });
    if (uses.length === 0) {
      if (nudged) throw new CloneRunError(`案を出さずに終わりました(${o.final} が来ませんでした)`);
      nudged = true;
      messages.push({ role: "user", content: [{ type: "text", text: `【アプリ】${o.final} を1回呼んで、この回を終えてください。` }] });
      continue;
    }
    const results: unknown[] = [];
    let done = false;
    for (const u of uses) {
      let r: { content: string; isError: boolean };
      if (u.name === o.final) {
        if (done) r = { content: "この回の案は、もう受け取りました。", isError: true };
        else {
          const f = o.onFinal(u.input, o.clock());
          done = f.done;
          r = f;
        }
      } else if (names.has(u.name) && READ_TOOL_NAMES.has(u.name)) {
        if (reads >= CLONE_MAX_READS) r = { content: `読む道具は1回に${CLONE_MAX_READS}回までです。${o.final} で案を出してください。`, isError: true };
        else {
          reads++;
          r = await runCloneRead(u.name, u.input, o.clock().getTime());
        }
      } else r = { content: `${u.name} という道具はありません。`, isError: true };
      results.push({ type: "tool_result", tool_use_id: u.id, content: r.content, ...(r.isError ? { is_error: true } : {}) });
    }
    if (done) return { reads };
    messages.push({ role: "user", content: results });
  }
  throw new CloneRunError(`${CLONE_MAX_CALLS}回呼んでも、${o.final} が来ませんでした`);
}

// ---- 最初の発言(【アプリ】の文) ----

const list = (items: string[], empty: string) => (items.length ? items.map((s) => `- ${s}`).join("\n") : empty);
const w = (x: Want) => `${WEIGHT_LABEL[x.weight]}: ${x.text}`;

/** 表を見直す回の最初の発言。決めた物・見ていない案・外した物・人間の直し・自分の決まりを渡す */
export function wantsContext(now: Date, trigger: CloneRun["trigger"]): string {
  const decided = listWants("decided");
  const pending = listWants("proposed");
  const dropped = listWants("dropped");
  const edits = recentEdits(EDITS_READ);
  const notes = listNotes("adopted", ADOPTED_NOTES_READ);
  return [
    `【アプリ】今は ${nowLabel(now)} です。${trigger === "weekly" ? "週に1回の見直しの回です。" : "人間が「表を見直す」を押した回です。"}`,
    "",
    `## 決めたやりたい事(人間が決めた物。${decided.length}件)`,
    list(
      decided.map((x) => `[id ${x.id}] ${w(x)}`),
      "(まだありません)"
    ),
    "",
    `## まだ人間が見ていない案(${pending.length}件。同じ物は出さない)`,
    list(pending.map(w), "(ありません)"),
    "",
    `## 外したやりたい事(出し直さない。新しい順に${dropped.length}件)`,
    list(
      dropped.map((x) => x.text),
      "(ありません)"
    ),
    "",
    `## 人間の直し(あなたの元の案 → 人間が決めた形。新しい順に${edits.length}件)`,
    list(
      edits.map((x) => `「${x.originalText}」(${WEIGHT_LABEL[x.originalWeight]}) → 「${x.text}」(${WEIGHT_LABEL[x.weight]})`),
      "(ありません)"
    ),
    "",
    `## 自分の決まり(人間が採った物。必ず従う。${notes.length}件)`,
    list(
      notes.map((n) => n.text),
      "(ありません)"
    ),
  ].join("\n");
}

const pct = (r: number | null) => (r === null ? "数えられない(判断した案が0件)" : `${Math.round(r * 100)}%`);
const statLines = (s: WantStats) => [s.proposed, s.asIs, s.edited, s.dropped, s.pending];

/** ふり返りの数(アプリが数える)。週 = 今から7日前まで */
export function reviewStats(now: Date): ReviewStats {
  const from = new Date(now.getTime() - WEEK_MS).toISOString();
  return { from, to: now.toISOString(), week: wantStats(from), all: wantStats(null), weekUsd: spendSince("clone", from) };
}

/** 週のふり返りの回の最初の発言。数・この週の直しと外した物・今の決まり・前の週の割合を渡す */
export function reviewContext(now: Date, stats: ReviewStats): string {
  const edits = recentEdits(EDITS_READ, stats.from);
  const rejected = recentRejected(stats.from);
  const adopted = listNotes("adopted", ADOPTED_NOTES_READ);
  const proposed = listNotes("proposed");
  const prev = lastReview()?.stats ?? null;
  const [wk, all] = [statLines(stats.week), statLines(stats.all)];
  const names = ["出した案", "そのまま決めた", "直して決めた", "案のまま外した", "まだ人間が見ていない"];
  return [
    `【アプリ】今は ${nowLabel(now)} です。週のふり返りの回です。`,
    "",
    `## 数(アプリが数えた。この週 = ${nowLabel(new Date(stats.from))}〜${nowLabel(now)})`,
    ...names.map((n, i) => `- ${n}: この週 ${wk[i]}件 / これまで ${all[i]}件`),
    `- そのまま決めた割合: この週 ${pct(stats.week.asIsRate)} / これまで ${pct(stats.all.asIsRate)}`,
    `- 前のふり返りの週の割合: ${prev ? pct(prev.week.asIsRate) : "(前のふり返りはありません)"}`,
    `- この週のクローンの費用: ${stats.weekUsd.toFixed(2)}ドル`,
    "- 割合 = そのまま決めた ÷(そのまま決めた + 直して決めた + 案のまま外した)",
    "",
    `## この週に人間が直した案(元の案 → 人間が決めた形。${edits.length}件)`,
    list(
      edits.map((x) => `「${x.originalText}」(${WEIGHT_LABEL[x.originalWeight]}) → 「${x.text}」(${WEIGHT_LABEL[x.weight]})。訳: ${x.reason}`),
      "(ありません)"
    ),
    "",
    `## この週に人間が案のまま外した物(${rejected.length}件)`,
    list(
      rejected.map((x) => `${w(x)}。訳: ${x.reason}`),
      "(ありません)"
    ),
    "",
    `## 自分の決まり(人間が採った物。${adopted.length}件)`,
    list(
      adopted.map((n) => n.text),
      "(ありません)"
    ),
    "",
    `## まだ人間が採るか決めていない決まりの案(${proposed.length}件。同じ物は出さない)`,
    list(
      proposed.map((n) => n.text),
      "(ありません)"
    ),
  ].join("\n");
}

// ---- 回 ----

/** 表を見直す回の記録の文。外した数も書く */
export function wantsSummary(o: ProposeOutcome<Want>, reads: number): string {
  const parts = [`案を${o.added.length}件出しました。`];
  if (o.invalid) parts.push(`形が決まりと違う案を${o.invalid}件外しました。`);
  if (o.duplicate) parts.push(`前からある物と重なる案を${o.duplicate}件外しました。`);
  parts.push(`読む道具を${reads}回使いました。`);
  return parts.join("");
}

/** まとめの文をそろえる(続く空行を1つにし、長すぎる分は切る) */
export function cleanSummary(s: string): string {
  const t = s
    .replace(/\r/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return t.length > SUMMARY_MAX ? `${t.slice(0, SUMMARY_MAX - 1)}…` : t;
}

async function runWants(run: CloneRun, now: Date, clock: () => Date): Promise<CloneRun> {
  const got: { outcome: ProposeOutcome<Want> | null } = { outcome: null };
  const { reads } = await toolLoop({
    run,
    system: CLONE_WANTS_SYSTEM,
    tools: WANTS_TOOLS,
    first: wantsContext(now, run.trigger),
    final: PROPOSE_WANTS.name,
    clock,
    onFinal: (input, at) => {
      const items = (input as { items?: unknown } | null)?.items;
      if (!Array.isArray(items) || items.length === 0) return { content: "items に、1件以上の案を入れてください。", isError: true, done: false };
      const o = proposeWants(items, run.id, at);
      got.outcome = o;
      return { content: `受け取りました。案 ${o.added.length}件を、人間に見せます。`, isError: false, done: true };
    },
  });
  return finishRun(run.id, { status: "ok", summary: wantsSummary(got.outcome!, reads) }, clock());
}

async function runReview(run: CloneRun, now: Date, clock: () => Date): Promise<CloneRun> {
  const stats = reviewStats(now);
  const got: { summary: string; notes: ProposeOutcome<unknown> | null } = { summary: "", notes: null };
  await toolLoop({
    run,
    system: CLONE_REVIEW_SYSTEM,
    tools: REVIEW_TOOLS,
    first: reviewContext(now, stats),
    final: PROPOSE_NOTES.name,
    clock,
    onFinal: (input, at) => {
      const r = (input ?? {}) as { summary?: unknown; notes?: unknown };
      const summary = typeof r.summary === "string" ? cleanSummary(r.summary) : "";
      if (!summary) return { content: "summary に、人間へのまとめを書いてください。", isError: true, done: false };
      if (!Array.isArray(r.notes)) return { content: "notes は配列で渡してください(無ければ空の配列)。", isError: true, done: false };
      got.summary = summary;
      got.notes = proposeNotes(r.notes, run.id, at);
      return { content: `受け取りました。決まりの案 ${got.notes.added.length}件を、人間に見せます。`, isError: false, done: true };
    },
  });
  const n = got.notes!;
  return finishRun(run.id, { status: "ok", summary: got.summary, stats: { ...stats, notes: { added: n.added.length, invalid: n.invalid, duplicate: n.duplicate } } }, clock());
}

/** 印を付けた回を動かす。失敗しても投げずに、失敗の記録を返す */
async function execute(run: CloneRun, now: Date): Promise<CloneRun> {
  const startedReal = Date.now();
  const clock = () => new Date(now.getTime() + (Date.now() - startedReal));
  setLiveRun(run.id);
  try {
    return run.kind === "wants" ? await runWants(run, now, clock) : await runReview(run, now, clock);
  } catch (e) {
    console.error("clone: run failed", e instanceof Error ? e.message : e);
    const error = e instanceof CloneRunError ? e.message : friendlyError(e);
    return finishRun(run.id, { status: "failed", error }, clock());
  } finally {
    setLiveRun(null);
  }
}

/**
 * 「表を見直す」(人間のボタン)。表を見直す回だけを動かす。
 * 動いている回があれば投げる(CloneBusyError)。鍵が無い・上限に近い時は、動かさずに残した記録を返す。
 * 回はすぐ返し、続きは後ろで動かす(done で終わりを待てる)
 */
export function startButtonRun(now = new Date()): { run: CloneRun; done: Promise<CloneRun> } {
  if (runningRun(now)) throw new CloneBusyError("クローンが前の回を動かしています。終わってから押してください");
  const skip = skipReason(now);
  if (skip) {
    const run = recordSkip("wants", "button", skip, now);
    return { run, done: Promise.resolve(run) };
  }
  const run = claimRun("wants", "button", now);
  if (!run) throw new CloneBusyError("クローンが前の回を動かしています。終わってから押してください");
  return { run, done: execute(run, now) };
}

// ---- 週に1回 ----

/** その種類の週の回が、次に動く時刻(ミリ秒)。うまくいった回から7日。失敗した・止めた後は、24時間あける */
function nextMs(kind: RunKind, now: Date): number {
  const ok = lastRun(kind, "weekly", "ok");
  let at = ok ? Date.parse(ok.startedAt) + WEEK_MS : now.getTime();
  const last = lastRun(kind, "weekly");
  if (last && (last.status === "failed" || last.status === "skipped") && (!ok || last.startedAt > ok.startedAt)) {
    at = Math.max(at, Date.parse(last.startedAt) + RETRY_MS);
  }
  return at;
}

export interface WeeklyDue {
  review: boolean;
  wants: boolean;
  /** ほかの回が動いている */
  busy: boolean;
  /** 次に週の回が動く時刻(時が来ていれば今) */
  nextAt: string;
}

/** 週の回の時が来たか。ふり返りと表を見直す回を、それぞれ見る(片方だけ失敗した時に、もう片方を繰り返さない) */
export function weeklyDue(now = new Date()): WeeklyDue {
  const busy = !!runningRun(now);
  const r = nextMs("review", now);
  const wn = nextMs("wants", now);
  const t = now.getTime();
  return { review: r <= t, wants: wn <= t, busy, nextAt: new Date(Math.max(Math.min(r, wn), t)).toISOString() };
}

/** 週の仕事: ふり返り → 表を見直す(時が来た物だけ)。動かした回の記録を返す */
export async function runWeekly(now = new Date()): Promise<CloneRun[]> {
  const due = weeklyDue(now);
  const out: CloneRun[] = [];
  if (due.busy) return out;
  const startedReal = Date.now();
  const clock = () => new Date(now.getTime() + (Date.now() - startedReal));
  for (const kind of ["review", "wants"] as const) {
    if (!due[kind]) continue;
    const at = clock();
    const skip = skipReason(at);
    if (skip) {
      out.push(recordSkip(kind, "weekly", skip, at));
      continue;
    }
    const run = claimRun(kind, "weekly", at);
    if (!run) break;
    out.push(await execute(run, at));
  }
  return out;
}

const g = globalThis as unknown as { __cloneWeekly?: Promise<CloneRun[]> | null; __cloneTimer?: ReturnType<typeof setInterval> | null };

/** 自分からは動かない時(テストの中・CLONE_AUTO=off) */
function autoOff(): boolean {
  return !!process.env.NODE_TEST_CONTEXT || process.env.CLONE_AUTO === "off";
}

/** サーバーの中の1時間ごとのタイマーを掛ける(1つだけ。サーバーを止める邪魔はしない) */
function ensureTimer(): void {
  if (autoOff() || g.__cloneTimer) return;
  g.__cloneTimer = setInterval(() => {
    kickWeekly();
  }, TIMER_MS);
  g.__cloneTimer.unref?.();
}

/**
 * 週の回の時が来ていれば、後ろで動かし始める(待たない)。動かし始めたら true。
 * 毎時の仕事・タイマー・画面を開いた時(GET /api/clone)から呼ぶ。最初の回の印は、返る前に付く
 */
export function kickWeekly(now = new Date(), opts: { evenInTests?: boolean } = {}): boolean {
  if (autoOff() && !opts.evenInTests) return false;
  ensureTimer();
  if (g.__cloneWeekly) return false;
  const due = weeklyDue(now);
  if (due.busy || (!due.review && !due.wants)) return false;
  const p = runWeekly(now);
  g.__cloneWeekly = p;
  void p
    .catch((e) => console.error("clone: weekly failed", e instanceof Error ? e.message : e))
    .finally(() => {
      g.__cloneWeekly = null;
    });
  return true;
}

/** テストだけが使う: 後ろで動いている週の仕事を待つ */
export async function weeklyInFlight(): Promise<void> {
  await g.__cloneWeekly?.catch(() => {});
}
