/**
 * クローン(#1261)の回を動かす。段1の、やりたい事の表の案を作る(wants)と、週のふり返り(review)。
 * 段2・段3の、AI の質問と報告への答えの下書きを作り、人間が任せた種類の質問に答える(drafts)。
 *
 * - 受付(#1156)と同じく、my-todo のサーバーが Claude API を呼ぶ。モデルは受付と同じ(CHAT_MODEL)。考える量は high
 * - 費用は受付と同じ chat_usage に source = 'clone' で残す。月の上限(既定200ドル)は受付と合わせて数える。
 *   クローンだけの月の上限(既定50ドル)もある。どちらかに近ければ、動かさない
 * - 一度に動く回は1つだけ(lib/clone/store.ts の claimRun)。鍵が無い時と、上限に近い時は動かさずに残す(skipped)
 * - 週に1回: ふり返り → 表を見直す。毎時の仕事(lib/reminderJob.ts)・サーバーの中の1時間ごとのタイマー・
 *   画面を開いた時(GET /api/clone)の3つで、時が来たかを確かめる。テストの中では自分からは動かない
 * - 人間が「表を見直す」を押した時は、表を見直す回だけを動かす
 * - 毎時: 下書きの無い AI の質問・報告があれば、下書きの回を動かす(毎時の仕事とタイマー。kickHourly)
 * - 毎時: 秘書からの質問(#1336)の回を、その日の初めに1回動かす。答えていない物が3つまで(lib/clone/asks.ts)
 * - 人間が質問に答え終えた時: 秘書がまだ確かめたい事があれば、次の質問の回をすぐ動かす(#1371。kickAsksChain)。
 *   1日の数は決めない。秘書が「今はこれで十分」と言うか、人間が「今日はここまで」を押すまで続く。費用の上限は、ほかの回と同じ
 * - 受付・秘書長・クローンは、1人の「秘書」にまとめた(#1371)。決まり文に呼び名を入れ、最初の発言に窓で人間が決めた事を渡す
 * - 毎朝: 止まったタスクから、きょう人間に聞く物を選ぶ回(#1754。stall)を、5時から1日に1回動かす(lib/chief/stallDraft.ts)。
 *   動かせない時・続けて失敗した時も、数えて分かる事だけの報告を残す
 * - 毎夕: 今夜の順番を作る回(#1759。evening)を、17時から1日に1回動かす(lib/evening/draft.ts)。残し方は朝の報告と同じ
 * - クローンが書くのは、案(clone_wants・clone_notes・clone_drafts)と記録(clone_runs・chat_usage)だけ。
 *   段3で人間が任せた種類の質問だけは、人間の答えと同じ道で答える(lib/clone/drafts.ts の answerEnabled)
 */
import { chatApiKey, secretaryName } from "../chat/settings";
import { cloneMonthlyCap, costOf, monthSpend, monthStart, recordUsage, spendSince } from "../chat/cost";
import { CHAT_BETAS, CHAT_MODEL, echoable, friendlyError, SCHEMA_FAILED, SCHEMA_RETRIES, sdkCall, type ModelCall, type ModelReply } from "../chat/turn";
import { nowLabel, tokyoDay } from "../chat/time";
import type { ApiMessage } from "../chat/store";
import { getAiAliases } from "../aliases";
import { aiDisplayName } from "../aiName";
import { answerIsOption } from "../questions";
import { cloneAsksSystem, cloneDraftsSystem, cloneEveningSystem, cloneReviewSystem, cloneStallSystem, cloneTriageSystem, cloneWantsSystem, LEARNED_LINE_MAX, LEARNED_MAX } from "./prompt";
import { proposeTriage, recentSkips, triageQueue, TRIAGE_LABEL, type TriageOutcome, type TriageTarget } from "./triage";
import { listGoals } from "../three/store";
import { goalWeekOf } from "../todayThree";
import { runningPlans } from "../plans";
import { getFrameSettings } from "../frames";
import { decisionsSection } from "./digest";
import type { Decision } from "../reportDecisions";
import { hasSecret } from "./chiefRules";
import { acceptStall, stallCandidates, stallContext } from "../chief/stallDraft";
import { hasReport, savePlainReport, stallQueue } from "../chief/stallReport";
import { STALL_MAKE_HOUR, STALL_SHOW_HOUR } from "../chief/stallRules";
import { acceptEvening, eveningContext } from "../evening/draft";
import { eveningOff, hasOrder, savePlainOrder } from "../evening/order";
import { eveningCandidates, eveningPool } from "../evening/pool";
import { EVENING_MAKE_HOUR, eveningPhase } from "../evening/rules";
import {
  ASKS_TOOLS,
  DRAFTS_TOOLS,
  EVENING_TOOLS,
  PROPOSE_ASKS,
  PROPOSE_DRAFTS,
  PROPOSE_EVENING,
  PROPOSE_NOTES,
  PROPOSE_STALL,
  PROPOSE_TRIAGE,
  PROPOSE_WANTS,
  READ_TOOL_NAMES,
  REVIEW_TOOLS,
  runCloneRead,
  STALL_TOOLS,
  TRIAGE_TOOLS,
  WANTS_TOOLS,
} from "./tools";
import {
  askDiffs,
  asksFullReason,
  asksHaveMaterial,
  asksRoom,
  asksStoppedToday,
  ASKS_OPEN_MAX,
  openAskCount,
  proposeAsks,
  recentAsks,
  visibleOpenAsks,
  type Ask,
  type AskDiff,
  type AsksOutcome,
} from "./asks";
import {
  answerEnabled,
  cloneLessons,
  clipText,
  draftTargets,
  DRAFTS_PER_RUN,
  expireDrafts,
  proposeDrafts,
  recentHumanAnswers,
  recentOutcomes,
  recentReportChoices,
  type DraftsOutcome,
  type DraftTargetItem,
} from "./drafts";
import { REPORT_ACTION_LABEL, type QuestionDraftBody, type ReportDraftBody } from "./outcome";
import {
  addRunCost,
  claimRun,
  EDITS_READ,
  failedRuns,
  finishRun,
  hasMoney,
  lastActiveRun,
  lastReview,
  lastRun,
  listNotes,
  listWants,
  noteLine,
  oneLine,
  promptNotes,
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
/** 毎時の下書きの回が失敗した後に、試し直すまでの時間(同じ物で失敗し続けて、費用を重ねない) */
export const DRAFTS_RETRY_MS = 6 * 3_600_000;
/** 下書きの回に渡す、質問と報告の文の長さ(字) */
export const TARGET_TEXT_READ = 1500;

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
  if (!callForTest && !chatApiKey()) return "API の鍵がありません。窓の上の欄で鍵を入れると動きます";
  const s = monthSpend(now);
  if (s.usd + CLONE_RESERVE_USD > s.cap) return `今月の上限(${s.cap}ドル)に近いので止めました。来月の1日に戻ります`;
  // クローンだけの上限(#1261 の段2で、人間が決めた)。下書きと答えも、ここで止まる
  const cap = cloneMonthlyCap();
  if (cloneMonthUsd(now) + CLONE_RESERVE_USD > cap) return `窓の外の回の今月の上限(${cap}ドル)に近いので止めました。来月の1日に戻ります`;
  return null;
}

/** 今月のクローンの費用(ドル) */
export function cloneMonthUsd(now = new Date()): number {
  return spendSince("clone", monthStart(now).toISOString());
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
  let schemaFailed = 0;
  let spent = 0;
  for (let calls = 0; calls < CLONE_MAX_CALLS; calls++) {
    if (spent >= CLONE_RESERVE_USD) throw new CloneRunError(`1回の上限(${CLONE_RESERVE_USD}ドル)に届いたので、途中で止めました`);
    const reply: ModelReply = await call(cloneParams(o.system, o.tools, messages), { text: () => {}, tool: () => {} });
    const { usd, tokens } = costOf(reply.usage, CHAT_MODEL, reply.model);
    recordUsage({ at: o.clock().toISOString(), conversationId: null, model: reply.model || CHAT_MODEL, tokens, usd, source: "clone" });
    addRunCost(o.run.id, usd);
    spent += usd;
    if (reply.stop_reason === "refusal") throw new CloneRunError("Claude がこの回に答えませんでした(安全の決まりで断りました)");
    if (reply.stop_reason === SCHEMA_FAILED) {
      if (schemaFailed++ < SCHEMA_RETRIES) continue;
      throw new CloneRunError("返事の形が続けて崩れました");
    }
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
  const notes = promptNotes();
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
    list(notes.map(noteLine), "(ありません)"),
    "",
    decisionsSection(now),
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
  const adopted = promptNotes();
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
    `- この週の窓の外の回の費用: ${stats.weekUsd.toFixed(2)}ドル`,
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
    list(adopted.map(noteLine), "(ありません)"),
    "",
    `## まだ人間が採るか決めていない決まりの案(${proposed.length}件。同じ物は出さない)`,
    list(
      proposed.map((n) => n.text),
      "(ありません)"
    ),
    "",
    decisionsSection(now),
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

/**
 * 今週わかった事(#1371)をそろえる。1行にし、長すぎる行・お金の額・秘密らしき物の行は外す。3行まで。
 * 形が違っても回は止めない(表の案は残す)
 */
export function cleanLearned(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const r of raw) {
    const t = typeof r === "string" ? oneLine(r) : "";
    if (!t || t.length > LEARNED_LINE_MAX || hasMoney(t) || hasSecret(t) || out.includes(t)) continue;
    out.push(t);
    if (out.length >= LEARNED_MAX) break;
  }
  return out;
}

async function runWants(run: CloneRun, now: Date, clock: () => Date): Promise<CloneRun> {
  const got: { outcome: ProposeOutcome<Want> | null; learned: string[] } = { outcome: null, learned: [] };
  const { reads } = await toolLoop({
    run,
    system: cloneWantsSystem(secretaryName()),
    tools: WANTS_TOOLS,
    first: wantsContext(now, run.trigger),
    final: PROPOSE_WANTS.name,
    clock,
    onFinal: (input, at) => {
      const items = (input as { items?: unknown } | null)?.items;
      if (!Array.isArray(items) || items.length === 0) return { content: "items に、1件以上の案を入れてください。", isError: true, done: false };
      const o = proposeWants(items, run.id, at);
      got.outcome = o;
      got.learned = cleanLearned((input as { learned?: unknown } | null)?.learned);
      return { content: `受け取りました。案 ${o.added.length}件を、人間に見せます。`, isError: false, done: true };
    },
  });
  return finishRun(run.id, { status: "ok", summary: wantsSummary(got.outcome!, reads), learned: got.learned.length ? got.learned : null }, clock());
}

async function runReview(run: CloneRun, now: Date, clock: () => Date): Promise<CloneRun> {
  const stats = reviewStats(now);
  const got: { summary: string; notes: ProposeOutcome<unknown> | null } = { summary: "", notes: null };
  await toolLoop({
    run,
    system: cloneReviewSystem(secretaryName()),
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

// ---- 下書きの回(段2・段3) ----

const aiLabel = (actor: string, aliases: Record<string, string>) => aiDisplayName(actor.replace(/^ai:/, ""), aliases);
const ref = (seq: number | null, title: string) => `#${seq ?? "?"}「${clipText(title, 40)}」`;
const oneLineClip = (s: string, n: number) => clipText(s.replace(/\s+/g, " ").trim(), n);

/** 報告の「決める事」(#1625)を、番号つきで並べる */
const decisionsText = (decisions: Decision[]) =>
  [
    "決める事(reject の時は picks に、この順で選択肢の番号を入れる):",
    ...decisions.map((d, i) => `決める事${i + 1}. ${d.ask}\n${d.background ? `  背景: ${d.background}\n` : ""}${d.undecided ? `  決めないと: ${d.undecided}\n` : ""}${d.options.map((o, k) => `  ${k + 1}. ${o}${d.pick === k ? `(報告した AI の勧め: ${d.why ?? ""})` : ""}`).join("\n")}`),
  ].join("\n");

/** 下書きの回の最初の発言。下書きを作る物・人間の前の答えと選び方・前の下書きの結果・人間の一言・やりたい事・自分の決まりを渡す */
export function draftsContext(now: Date, trigger: CloneRun["trigger"], targets: DraftTargetItem[]): string {
  const aliases = getAiAliases();
  const answers = recentHumanAnswers();
  const reports = recentReportChoices();
  const outcomes = recentOutcomes();
  const lessons = cloneLessons();
  const decided = listWants("decided");
  const notes = promptNotes();
  const head = trigger === "hourly" ? "毎時の下書きの回です。" : "人間が「下書きを作る」を押した回です。";
  const target = (t: DraftTargetItem) => {
    const when = nowLabel(new Date(t.at));
    if (t.target === "question") {
      return [
        `### [質問 q${t.id}] ${aiLabel(t.asker, aliases)} の質問(${ref(t.seq, t.title)}。${when})`,
        clipText(t.text.trim(), TARGET_TEXT_READ),
        t.options.length ? `選択肢(option に番号を入れる):\n${t.options.map((o, i) => `${i + 1}. ${o}`).join("\n")}` : "(選択肢はありません。text に答えを書く)",
        // 質問した AI の案(#1338)。人間がいつも案どおりとは限らないので、前の答えと比べて選ぶ
        ...(t.aiPick ? [`質問した AI の案: 「${t.aiPick}」(${t.aiPickReason ?? ""})`] : []),
      ].join("\n");
    }
    return [
      `### [報告 #${t.id}] ${aiLabel(t.asker, aliases)} の報告(${ref(t.seq, t.title)}。${when})`,
      clipText(t.text.trim() || "(報告の文がありません)", TARGET_TEXT_READ),
      ...(t.decisions ? [decisionsText(t.decisions)] : []),
      "選べる物(action): approve=完了にする / reject=続けて依頼する(reject_text に頼む事) / withdraw=取り下げる",
    ].join("\n");
  };
  const outcomeLine = (o: ReturnType<typeof recentOutcomes>[number]) => {
    const d = o.draft;
    const mine =
      d.target === "question"
        ? `「${oneLineClip((d.body as QuestionDraftBody).answer, 60)}」`
        : (() => {
            const b = d.body as ReportDraftBody;
            const what = b.words || b.rejectText;
            return `「${REPORT_ACTION_LABEL[b.action] ?? b.action}${what ? `: ${oneLineClip(what, 40)}` : ""}」`;
          })();
    const label = d.status === "used" ? "そのまま" : d.status === "edited" ? "直した" : "ほかの答え";
    return `${aiLabel(d.ai, aliases)} の${d.target === "question" ? "質問" : "報告"} ${ref(o.seq, o.title)}: 下書き${mine} → 人間「${oneLineClip(d.humanChoice ?? "", 60)}」(${label})`;
  };
  return [
    `【アプリ】今は ${nowLabel(now)} です。${head}`,
    "",
    `## 下書きを作る物(${targets.length}件。古い順。1つに1件の下書きを出す)`,
    targets.map(target).join("\n\n"),
    "",
    `## 人間が前に答えた質問(新しい順に${answers.length}件)`,
    list(
      answers.map(
        (a) =>
          `${aiLabel(a.asker, aliases)} ${ref(a.seq, a.title)}: 「${oneLineClip(a.question, 80)}」 → 「${oneLineClip(a.answer, 80)}」` +
          // AI の案と人間の答えの差(#1338)。案どおりか、違ったか
          (a.aiPick ? `(AI の案「${oneLineClip(a.aiPick, 40)}」${answerIsOption(a.answer, a.aiPick) ? "どおり" : "と違う"})` : "")
      ),
      "(ありません)"
    ),
    "",
    `## 人間が前に選んだ報告(新しい順に${reports.length}件)`,
    list(
      reports.map((r) => `${r.asker ? aiLabel(r.asker, aliases) : "AI"} ${ref(r.seq, r.title)} → ${r.result}${r.reason ? `(「${oneLineClip(r.reason, 60)}」)` : ""}`),
      "(ありません)"
    ),
    "",
    `## あなたの下書きと、人間が選んだ物(新しい順に${outcomes.length}件)`,
    list(outcomes.map(outcomeLine), "(ありません)"),
    "",
    `## 人間の一言(あなたの答えに、人間が書いた事。必ず合わせる。新しい順に${lessons.length}件)`,
    list(
      lessons.map((l) => `${l.what ? `「${oneLineClip(l.what, 60)}」に: ` : ""}${oneLineClip(l.note, 300)}`),
      "(ありません)"
    ),
    "",
    `## 決めたやりたい事(人間が決めた物。${decided.length}件)`,
    list(decided.map(w), "(まだありません)"),
    "",
    `## 自分の決まり(人間が採った物。必ず従う。${notes.length}件)`,
    list(notes.map(noteLine), "(ありません)"),
    "",
    decisionsSection(now),
  ].join("\n");
}

/** 下書きの回の記録の文。外した数と、段3で答えた数も書く */
export function draftsSummary(o: DraftsOutcome, reads: number, s3: { answered: number; held: number }): string {
  const parts = [`下書きを${o.added.length}件作りました。`];
  if (o.invalid) parts.push(`形が決まりと違う下書きを${o.invalid}件外しました。`);
  if (o.duplicate) parts.push(`同じ物への2つ目を${o.duplicate}件外しました。`);
  if (o.closed) parts.push(`作る間に、ほかで閉じた物が${o.closed}件ありました。`);
  if (s3.answered) parts.push(`任せた種類の質問に${s3.answered}件答えました。`);
  if (s3.held) parts.push(`任せた種類でも、答えずに残した質問が${s3.held}件あります。`);
  parts.push(`読む道具を${reads}回使いました。`);
  return parts.join("");
}

async function runDrafts(run: CloneRun, now: Date, clock: () => Date): Promise<CloneRun> {
  expireDrafts(now);
  const targets = draftTargets(DRAFTS_PER_RUN);
  if (targets.length === 0) return finishRun(run.id, { status: "ok", summary: "下書きを作る物はありませんでした。" }, clock());
  const got: { outcome: DraftsOutcome | null } = { outcome: null };
  const { reads } = await toolLoop({
    run,
    system: cloneDraftsSystem(secretaryName()),
    tools: DRAFTS_TOOLS,
    first: draftsContext(now, run.trigger, targets),
    final: PROPOSE_DRAFTS.name,
    clock,
    onFinal: (input, at) => {
      const items = (input as { items?: unknown } | null)?.items;
      if (!Array.isArray(items) || items.length === 0) return { content: "items に、1件以上の下書きを入れてください。", isError: true, done: false };
      const o = proposeDrafts(items, targets, run.id, at);
      got.outcome = o;
      return { content: `受け取りました。下書き ${o.added.length}件を、人間に見せます。`, isError: false, done: true };
    },
  });
  const o = got.outcome!;
  // 段3: 人間が任せた種類の質問に、下書きのとおりに答える(送るのはアプリ。守りは lib/clone/guard.ts)
  const s3 = answerEnabled(o.added, run.id, clock());
  return finishRun(run.id, { status: "ok", summary: draftsSummary(o, reads, s3) }, clock());
}

// ---- 秘書からの質問の回(#1336・#1371) ----

const ASK_STATUS_LABEL: Record<string, string> = { open: "まだ答えていない", answered: "答えた", dismissed: "今は答えない" };
const ASK_HEAD: Record<CloneRun["trigger"], string> = {
  hourly: "毎時の確かめで動いた、質問を作る回です(その日の初めの回)。",
  chain: "人間が前の質問に答え終えたので、続けて動いた質問の回です。",
  button: "人間が「質問を作る」を押した回です。",
  weekly: "質問を作る回です。",
};

/** 質問の回の最初の発言。今回作ってよい数・違った物・前の質問・やりたい事・自分の決まり・窓で決めた事を渡す */
export function asksContext(now: Date, trigger: CloneRun["trigger"], diffs: AskDiff[], room: number): string {
  const decided = listWants("decided");
  const notes = promptNotes();
  const past = recentAsks(20);
  const today = recentAsks(1000).filter((a) => tokyoDay(new Date(a.createdAt)) === tokyoDay(now)).length;
  return [
    `【アプリ】今は ${nowLabel(now)} です。${ASK_HEAD[trigger]}`,
    `今回作ってよい数: ${room}件(答えていない質問と合わせて${ASKS_OPEN_MAX}つまで。答えていない質問は今 ${openAskCount()}件。今日作った質問は ${today}件)`,
    "",
    `## 違った物(あなたの下書きや判断と、人間が選んだ物が違った所。新しい順に${diffs.length}件。「なぜ違ったか」は1回に1つまで)`,
    list(
      diffs.map((d) => `[違い ${d.n}] ${d.line}`),
      "(ありません)"
    ),
    "",
    `## 前の質問(同じ事は聞かない。新しい順に${past.length}件)`,
    list(
      past.map((a) => `「${oneLineClip(a.text, 80)}」 → ${a.status === "answered" ? `「${oneLineClip(a.answer ?? "", 60)}」` : ASK_STATUS_LABEL[a.status]}`),
      "(ありません)"
    ),
    "",
    `## 決めたやりたい事(人間が決めた物。${decided.length}件)`,
    list(decided.map(w), "(まだありません)"),
    "",
    `## 自分の決まり(人間が採った物。必ず従う。${notes.length}件)`,
    list(notes.map(noteLine), "(ありません)"),
    "",
    decisionsSection(now),
  ].join("\n");
}

/** 質問の回の記録の文。外した数と、続けるか(秘書が今はこれで十分と言ったか)も書く */
export function asksSummary(o: AsksOutcome, reads: number, satisfied: boolean | null = null): string {
  const parts = [`質問を${o.added.length}件作りました。`];
  if (o.invalid) parts.push(`形が決まりと違う質問を${o.invalid}件外しました。`);
  if (o.duplicate) parts.push(`前と同じ質問を${o.duplicate}件外しました。`);
  if (o.capped) parts.push(`答えていない数の上限を越える質問を${o.capped}件外しました。`);
  if (satisfied === false) parts.push("答え終えたら、続けて聞きます。");
  if (satisfied === true) parts.push("今はこれで十分です。");
  parts.push(`読む道具を${reads}回使いました。`);
  return parts.join("");
}

async function runAsks(run: CloneRun, now: Date, clock: () => Date): Promise<CloneRun> {
  const room = asksRoom(now);
  // 作れる数が無い時(答えていない物が3つ・今日はここまで)は、Claude API を呼ばない(費用を使わない)
  if (room === 0) return finishRun(run.id, { status: "ok", summary: asksFullReason(now) ?? "作れる数がありませんでした。" }, clock());
  const diffs = askDiffs(now);
  const got: { outcome: AsksOutcome | null; satisfied: boolean } = { outcome: null, satisfied: true };
  const { reads } = await toolLoop({
    run,
    system: cloneAsksSystem(secretaryName()),
    tools: ASKS_TOOLS,
    first: asksContext(now, run.trigger, diffs, room),
    final: PROPOSE_ASKS.name,
    clock,
    onFinal: (input, at) => {
      const r = (input ?? {}) as { items?: unknown; satisfied?: unknown };
      if (!Array.isArray(r.items)) return { content: "items は配列で渡してください(聞く事が無ければ空の配列)。", isError: true, done: false };
      const o = proposeAsks(r.items, diffs, run.id, at);
      got.outcome = o;
      // 続けるのは、秘書が「まだ確かめたい」と言い(false)、この回で質問を出せた時だけ。書いていない・出せなかった時は続けない
      got.satisfied = !(r.satisfied === false && o.added.length > 0);
      return { content: `受け取りました。質問 ${o.added.length}件を、窓に出します。`, isError: false, done: true };
    },
  });
  return finishRun(run.id, { status: "ok", summary: asksSummary(got.outcome!, reads, got.satisfied), satisfied: got.satisfied }, clock());
}

// ---- 止まったタスクの朝の報告の回(#1754) ----

async function runStall(run: CloneRun, now: Date, clock: () => Date): Promise<CloneRun> {
  if (hasReport(tokyoDay(now))) return finishRun(run.id, { status: "ok", summary: "今日の朝の報告は、もうあります。" }, clock());
  const q = stallQueue(now);
  const candidates = stallCandidates(q);
  // 聞く物が無い時は、Claude API を呼ばない(費用を使わない)
  if (!candidates.length) return finishRun(run.id, { status: "ok", summary: "止まっているタスクに、人間に聞く物はありませんでした。" }, clock());
  const got = { shown: [] as number[], asked: 0 };
  let fixes = 0;
  const { reads } = await toolLoop({
    run,
    system: cloneStallSystem(secretaryName()),
    tools: STALL_TOOLS,
    first: stallContext(now, candidates),
    final: PROPOSE_STALL.name,
    clock,
    onFinal: (input, at) => {
      const r = acceptStall(input, q, run.id, fixes, at);
      if (!r.done) fixes++;
      got.shown = r.shown ?? [];
      got.asked = r.asked ?? 0;
      return r;
    },
  });
  const more = got.asked ? `担当の AI に、もう1回聞いた物が${got.asked}件あります。` : "";
  return finishRun(run.id, { status: "ok", summary: `止まっている${candidates.length}件から、きょう聞く事を${got.shown.length}件選びました(${got.shown.map((n) => `#${n}`).join("・")})。${more}読む道具を${reads}回使いました。` }, clock());
}

// ---- 日付なしの仕分けの下書きの回(#1485) ----

/** 仕分けの回の最初の発言。一覧(番号・題名・置き場・テーマ・計画・動いていない日数・説明の頭)と、物差しを渡す */
export function triageContext(now: Date, targets: TriageTarget[]): string {
  const week = goalWeekOf(tokyoDay(now));
  const themes = new Map(getFrameSettings().categories.map((c) => [c.id, c.name]));
  const goals = listGoals("week", week);
  const plans = runningPlans();
  const decided = listWants("decided");
  const notes = promptNotes();
  const skips = recentSkips();
  const place = (st: string) => (st === "doing" ? "作業中" : st === "inbox" ? "Inbox" : "Todo");
  return [
    `【アプリ】今は ${nowLabel(now)} です。ホームの「日付なし」に並ぶ人間のタスク ${targets.length}件の、行き先を下書きしてください(propose_triage)。`,
    "",
    `## 日付なしのタスク(${targets.length}件。長く動いていない順)`,
    list(
      targets.map((t) => {
        const head = (t.task.description ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
        return [
          `#${t.task.seq} ${oneLineClip(t.task.title, 80)}`,
          place(t.task.status),
          t.theme ? `テーマ: ${t.theme}` : null,
          t.plan ? `計画: 【${t.plan}】` : null,
          `${t.idleDays}日動いていない`,
          head ? `説明: ${head}` : null,
        ]
          .filter(Boolean)
          .join(" | ");
      }),
      "(ありません)",
    ),
    "",
    `## 今週の目標(テーマごと。${goals.length}件)`,
    list(goals.map((g) => `${themes.get(g.category) ?? g.category}: ${g.text}`), "(まだありません)"),
    "",
    `## 走っている計画(${plans.length}件)`,
    list(plans.slice(0, 20).map((p) => `${oneLineClip(p.title, 60)}(${p.done}/${p.total}段)${p.next ? ` 次: #${p.next.seq} ${oneLineClip(p.next.title, 40)}` : ""}`), "(ありません)"),
    "",
    `## 前に外された下書き(人間が「違う」とした行き先。同じタスクに同じ行き先を出さない。${skips.length}件)`,
    list(skips.map((x) => `#${x.seq} ${oneLineClip(x.title, 60)} → ${TRIAGE_LABEL[x.dest]}(訳: ${oneLineClip(x.why, 40)})`), "(ありません)"),
    "",
    `## 決めたやりたい事(人間が決めた物。${decided.length}件)`,
    list(decided.map(w), "(まだありません)"),
    "",
    `## 自分の決まり(人間が採った物。必ず従う。${notes.length}件)`,
    list(notes.map(noteLine), "(ありません)"),
  ].join("\n");
}

/** 仕分けの回の記録の文 */
export function triageSummary(o: TriageOutcome, total: number): string {
  const parts = [`日付なしの${total}件のうち、${o.added}件の行き先を下書きしました。`];
  if (o.invalid) parts.push(`形が決まりと違う下書きを${o.invalid}件外しました。`);
  return parts.join("");
}

async function runTriage(run: CloneRun, now: Date, clock: () => Date): Promise<CloneRun> {
  const targets = triageQueue(now);
  // 下書きする物が無い時は、Claude API を呼ばない(費用を使わない)
  if (targets.length === 0) return finishRun(run.id, { status: "ok", summary: "下書きする日付なしのタスクはありませんでした。" }, clock());
  const got: { outcome: TriageOutcome | null } = { outcome: null };
  await toolLoop({
    run,
    system: cloneTriageSystem(secretaryName()),
    tools: TRIAGE_TOOLS,
    first: triageContext(now, targets),
    final: PROPOSE_TRIAGE.name,
    clock,
    onFinal: (input, at) => {
      const r = (input ?? {}) as { items?: unknown };
      if (!Array.isArray(r.items)) return { content: "items は配列で渡してください。", isError: true, done: false };
      const o = proposeTriage(r.items, targets, run.id, at);
      got.outcome = o;
      return { content: `受け取りました。${o.added}件の下書きを、ホームの日付なしに出します。`, isError: false, done: true };
    },
  });
  return finishRun(run.id, { status: "ok", summary: triageSummary(got.outcome!, targets.length) }, clock());
}

// ---- 今夜の順番の回(#1759) ----

const localDay = (d: Date) => d.toLocaleDateString("sv-SE");

async function runEvening(run: CloneRun, now: Date, clock: () => Date): Promise<CloneRun> {
  if (hasOrder(localDay(now))) return finishRun(run.id, { status: "ok", summary: "今夜の順番は、もうあります。" }, clock());
  const candidates = eveningCandidates(eveningPool(now));
  // 並べる物が無い時は、Claude API を呼ばない(費用を使わない)
  if (!candidates.length) return finishRun(run.id, { status: "ok", summary: "今夜できる物は、ありませんでした。" }, clock());
  const got = { count: 0, preps: 0 };
  let fixes = 0;
  await toolLoop({
    run,
    system: cloneEveningSystem(secretaryName()),
    tools: EVENING_TOOLS,
    first: eveningContext(now, candidates),
    final: PROPOSE_EVENING.name,
    clock,
    onFinal: (input, at) => {
      const r = acceptEvening(input, candidates, run.id, fixes, at);
      if (!r.done) fixes++;
      got.count = r.count ?? 0;
      got.preps = r.preps ?? 0;
      return r;
    },
  });
  const preps = got.preps ? `考えが要る${got.preps}件は、担当の AI に下ごしらえを頼みました。` : "";
  return finishRun(run.id, { status: "ok", summary: `今夜の順番に、${got.count}件を並べました。${preps}` }, clock());
}

/** 印を付けた回を動かす。失敗しても投げずに、失敗の記録を返す */
async function execute(run: CloneRun, now: Date): Promise<CloneRun> {
  const startedReal = Date.now();
  const clock = () => new Date(now.getTime() + (Date.now() - startedReal));
  setLiveRun(run.id);
  try {
    if (run.kind === "drafts") return await runDrafts(run, now, clock);
    if (run.kind === "asks") return await runAsks(run, now, clock);
    if (run.kind === "stall") return await runStall(run, now, clock);
    if (run.kind === "triage") return await runTriage(run, now, clock);
    if (run.kind === "evening") return await runEvening(run, now, clock);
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
 * 人間のボタン。「表を見直す」(wants)・「下書きを作る」(drafts)・「質問を作る」(asks。#1336)の回だけを動かす。
 * 動いている回があれば投げる(CloneBusyError)。鍵が無い・上限に近い時は、動かさずに残した記録を返す。
 * 質問は、1日の上限か答えていない数の上限に届いていれば、動かさずに残す(費用を使わない)。
 * 回はすぐ返し、続きは後ろで動かす(done で終わりを待てる)
 */
export function startButtonRun(now = new Date(), kind: "wants" | "drafts" | "asks" | "stall" | "triage" = "wants"): { run: CloneRun; done: Promise<CloneRun> } {
  if (runningRun(now)) throw new CloneBusyError(`${secretaryName()}が前の回を動かしています。終わってから押してください`);
  const skip = skipReason(now) ?? (kind === "asks" ? asksFullReason(now) : null);
  if (skip) {
    const run = recordSkip(kind, "button", skip, now);
    return { run, done: Promise.resolve(run) };
  }
  const run = claimRun(kind, "button", now);
  if (!run) throw new CloneBusyError(`${secretaryName()}が前の回を動かしています。終わってから押してください`);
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

const g = globalThis as unknown as {
  __cloneWeekly?: Promise<CloneRun[]> | null;
  __cloneHourly?: Promise<CloneRun[]> | null;
  __cloneChain?: Promise<CloneRun> | null;
  __cloneTimer?: ReturnType<typeof setInterval> | null;
};

/** 自分からは動かない時(テストの中・CLONE_AUTO=off) */
function autoOff(): boolean {
  return !!process.env.NODE_TEST_CONTEXT || process.env.CLONE_AUTO === "off";
}

/** サーバーの中の1時間ごとのタイマーを掛ける(1つだけ。サーバーを止める邪魔はしない) */
function ensureTimer(): void {
  if (autoOff() || g.__cloneTimer) return;
  g.__cloneTimer = setInterval(() => {
    kickHourly();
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
  if (g.__cloneWeekly || g.__cloneHourly || g.__cloneChain) return false;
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

// ---- 毎時(下書き) ----

/**
 * 毎時の下書きの回の時が来たか。下書きの無い AI の質問・報告があり、前の毎時の回が6時間の内に失敗していない。
 * 「来てから1時間の内に下書きを付ける」(質問607)ため、毎時の仕事とタイマーで確かめる
 */
export function draftsDue(now = new Date()): boolean {
  const last = lastRun("drafts", "hourly");
  if (last?.status === "failed" && Date.parse(last.startedAt) + DRAFTS_RETRY_MS > now.getTime()) return false;
  return draftTargets(1).length > 0;
}

/**
 * 届いてすぐの回を動かしてよいか(#1625)。今月の費用が、月の上限の今日までの日割り以内の時だけ。
 * 早く動かすと回の数が増える。月の途中で上限に届くと、週のふり返りも質問も止まるので、先の日の分は使わない
 */
export function soonAllowed(now = new Date()): boolean {
  const days = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  return cloneMonthUsd(now) < (cloneMonthlyCap() * now.getDate()) / days;
}

/**
 * 報告・質問が届いて少し後の、下書きの回(#1625。lib/clone/soon.ts から)。後ろで動かし、待たない。
 * started=動かし始めた / busy=ほかの回が動いている(後で試し直す) / no=動かさない(作る物が無い・費用・止めてある)
 */
export function kickDrafts(now = new Date(), opts: { evenInTests?: boolean } = {}): "started" | "busy" | "no" {
  if (autoOff() && !opts.evenInTests) return "no";
  if (g.__cloneWeekly || g.__cloneHourly || g.__cloneChain || runningRun(now)) return "busy";
  if (!draftsDue(now) || !soonAllowed(now) || skipReason(now)) return "no";
  const p = runHourlyDrafts(now);
  g.__cloneHourly = p;
  void p
    .catch((e) => console.error("clone: drafts failed", e instanceof Error ? e.message : e))
    .finally(() => {
      g.__cloneHourly = null;
    });
  return "started";
}

/** 毎時の下書きの回。動かさない時(鍵が無い・上限に近い)の記録は、24時間に1つだけ残す(毎時の記録で埋めない) */
export async function runHourlyDrafts(now = new Date()): Promise<CloneRun[]> {
  if (runningRun(now)) return [];
  const skip = skipReason(now);
  if (skip) {
    const last = lastRun("drafts", "hourly");
    if (last?.status === "skipped" && Date.parse(last.startedAt) + RETRY_MS > now.getTime()) return [];
    return [recordSkip("drafts", "hourly", skip, now)];
  }
  const run = claimRun("drafts", "hourly", now);
  if (!run) return [];
  return [await execute(run, now)];
}

// ---- 毎時(秘書からの質問。#1336・#1371) ----

/**
 * 毎時の質問の回の時が来たか。その日(日本時間)の初めの回として動かす。続きは、人間が答えた時に動く(kickAsksChain)。
 * 次のどれも満たす時だけ動かす。
 * - 人間が「今日はここまで」を押していない
 * - 答えていない質問が無い(窓には1つずつ出す。答えるか「今は答えない」を押すまで、足さない)
 * - 前の質問の回(毎時・続けて・ボタン)が、6時間の内に失敗していない
 * - 今日はまだ質問の回が動いていない。動いた後でも、次の時は動く
 *   - その回で秘書が「まだ」と言った(答えた時に続ける回を始められなかった時と、「今は答えない」の後を拾う)
 *   - その回が失敗して、6時間たった(同じ日でも試し直す)
 *   - その回より新しい違い(下書きや判断と、人間が選んだ物の違い)がある
 * - 聞く材料がある(決めたやりたい事・採った決まり・聞いていない違いの、どれか)
 */
export function asksDue(now = new Date()): boolean {
  if (asksStoppedToday(now)) return false;
  if (openAskCount() > 0) return false;
  const last = lastActiveRun("asks");
  if (last?.status === "failed" && Date.parse(last.startedAt) + DRAFTS_RETRY_MS > now.getTime()) return false;
  // 失敗の後は、6時間たてば同じ日でも試し直す(上で6時間の内は止めた)
  const more = (last?.status === "ok" && last.satisfied === false) || last?.status === "failed";
  if (last && !more && tokyoDay(new Date(last.startedAt)) === tokyoDay(now) && !askDiffs(now).some((d) => d.at > last.startedAt)) return false;
  return asksHaveMaterial(now);
}

/** 毎時の質問の回。動かさない時(鍵が無い・上限に近い)の記録は、24時間に1つだけ残す(毎時の記録で埋めない) */
export async function runHourlyAsks(now = new Date()): Promise<CloneRun[]> {
  if (runningRun(now)) return [];
  const skip = skipReason(now);
  if (skip) {
    const last = lastRun("asks", "hourly");
    const skippedLately = last?.status === "skipped" && now.getTime() - Date.parse(last.startedAt) < RETRY_MS;
    return skippedLately ? [] : [recordSkip("asks", "hourly", skip, now)];
  }
  const run = claimRun("asks", "hourly", now);
  if (!run) return [];
  return [await execute(run, now)];
}

// ---- 続けて聞く(#1371) ----

/**
 * 人間が質問に答え終えた後に、次の質問の回を続けるか。次のどれも満たす時だけ続ける。
 * - 人間が「今日はここまで」を押していない
 * - 答えていない質問が無い(窓には1つずつ出す。残っていれば、それが次の質問)
 * - いちばん新しい質問の回がうまくいき、秘書が「まだ確かめたい」と言った(satisfied = false)
 */
export function asksChainDue(now = new Date()): boolean {
  if (openAskCount() > 0) return false;
  return asksContinue(now);
}

/** 秘書がまだ確かめたい事を残しているか(いちばん新しい質問の回が「まだ」と言った。今日はここまでの日は false)。秘書の画面に出す */
export function asksContinue(now = new Date()): boolean {
  if (asksStoppedToday(now)) return false;
  const last = lastActiveRun("asks");
  return last?.status === "ok" && last.satisfied === false;
}

/**
 * 人間が質問に答えた時に呼ぶ(app/api/clone/asks/[id])。続ける時は、次の質問の回を後ろで動かし始め、true を返す(待たない)。
 * テストの中と CLONE_AUTO=off の時は、自分からは動かない(毎時の確かめと同じ。evenInTests で動かせる)。
 * 鍵が無い・費用の上限に近い時は動かさず、止めた記録を24時間に1つだけ残す。ほかの回が動いている時は続けない
 * (動いている回が終わった後の、毎時の確かめにも任せない。人間が次に答えた時に、また確かめる)
 */
export function kickAsksChain(now = new Date(), opts: { evenInTests?: boolean } = {}): boolean {
  if (autoOff() && !opts.evenInTests) return false;
  if (!asksChainDue(now)) return false;
  if (g.__cloneWeekly || g.__cloneHourly || g.__cloneChain || runningRun(now)) return false;
  const skip = skipReason(now);
  if (skip) {
    const last = lastRun("asks", "chain");
    const skippedLately = last?.status === "skipped" && now.getTime() - Date.parse(last.startedAt) < RETRY_MS;
    if (!skippedLately) recordSkip("asks", "chain", skip, now);
    return false;
  }
  const run = claimRun("asks", "chain", now);
  if (!run) return false;
  const p = execute(run, now);
  g.__cloneChain = p;
  void p
    .catch((e) => console.error("clone: asks chain failed", e instanceof Error ? e.message : e))
    .finally(() => {
      g.__cloneChain = null;
    });
  return true;
}

/** テストだけが使う: 後ろで動いている、続けて聞く回を待つ */
export async function chainInFlight(): Promise<void> {
  await g.__cloneChain?.catch(() => {});
}

/** 窓の上の「秘書からの質問」の欄に出す物(#1371) */
export interface AsksBox {
  /** 出す質問(答えていない物。古い順)。「今日はここまで」の日は空 */
  asks: Ask[];
  /** 「今日はここまで」を押した日 */
  stoppedToday: boolean;
  /** 次の質問を考えている(質問の回が動いている) */
  thinking: boolean;
  /** 秘書が「今はこれで十分」と言って、今日の質問を終えた(答えていない物は無い) */
  done: boolean;
  /** 費用の上限・鍵が無いので、質問を止めている訳。止めていなければ null */
  stop: string | null;
}

/** 窓の上の欄の様子。答えていない質問・今日はここまで・考えている・今はこれで十分・費用で止めている */
export function asksBox(now = new Date()): AsksBox {
  const stoppedToday = asksStoppedToday(now);
  const asks = visibleOpenAsks(now);
  const running = runningRun(now);
  const thinking = !stoppedToday && running?.kind === "asks";
  const last = lastActiveRun("asks");
  const done = !stoppedToday && !thinking && asks.length === 0 && last?.status === "ok" && last.satisfied === true && tokyoDay(new Date(last.startedAt)) === tokyoDay(now);
  return { asks, stoppedToday, thinking, done, stop: stoppedToday ? null : skipReason(now) };
}

// ---- 毎朝(止まったタスクの報告。#1754) ----

const tokyoHour = (d: Date) => Number(d.toLocaleString("en-US", { timeZone: "Asia/Tokyo", hour: "2-digit", hourCycle: "h23" }));
/** 朝の報告の回を、1日に試す回数 */
export const STALL_TRIES = 2;

/** 朝の報告の回の時が来たか。5時から、今日の報告が無く、人間に聞く物がある時だけ */
export function stallDue(now = new Date()): boolean {
  return tokyoHour(now) >= STALL_MAKE_HOUR && !hasReport(tokyoDay(now)) && stallQueue(now).ask.length > 0;
}

/**
 * 朝の報告の回。動かせない時(鍵が無い・上限に近い)と、2回失敗した時(7時を過ぎていれば1回)は、
 * 数えて分かる事だけの報告を残す。朝に何も出ないと、止まった物が無い日と見分けが付かないため
 */
export async function runHourlyStall(now = new Date()): Promise<CloneRun[]> {
  if (runningRun(now)) return [];
  const skip = skipReason(now);
  if (skip) {
    savePlainReport("秘書の見立てを作れませんでした(費用の上限か、鍵の設定)。数えて分かる事だけを出します", now);
    return [recordSkip("stall", "hourly", skip, now)];
  }
  const run = claimRun("stall", "hourly", now);
  if (!run) return [];
  const r = await execute(run, now);
  if (r.status === "failed") {
    const since = `${tokyoDay(now)}T00:00:00+09:00`;
    const tries = failedRuns("stall", new Date(since).toISOString());
    if (tries >= STALL_TRIES || tokyoHour(now) >= STALL_SHOW_HOUR) savePlainReport("秘書の見立てを作れませんでした。数えて分かる事だけを出します", now);
  }
  return [r];
}

// ---- 毎夕(今夜の順番。#1759) ----

/** 今夜の順番の回を、1日に試す回数 */
export const EVENING_TRIES = 2;
const EVENING_FAILED = "秘書の見立てを作れませんでした。日付と旗から分かる順に出します";

/** 今夜の順番を作る時が来たか。17時から 23:45 まで、今日の順番が無く、今夜できる物がある時だけ */
export function eveningDue(now = new Date()): boolean {
  return now.getHours() >= EVENING_MAKE_HOUR && eveningPhase(now) !== "after" && !eveningOff() && !hasOrder(localDay(now)) && eveningPool(now).ready.length > 0;
}

/**
 * 今夜の順番の回。動かせない時(鍵が無い・上限に近い)と、2回失敗した時(20時を過ぎていれば1回)は、
 * 日付と旗から分かる順だけを残す。順番が出ない夜を作らないため
 */
export async function runHourlyEvening(now = new Date()): Promise<CloneRun[]> {
  if (runningRun(now)) return [];
  const skip = skipReason(now);
  if (skip) {
    savePlainOrder(EVENING_FAILED, now);
    return [recordSkip("evening", "hourly", skip, now)];
  }
  const run = claimRun("evening", "hourly", now);
  if (!run) return [];
  const r = await execute(run, now);
  if (r.status === "failed") {
    const midnight = new Date(now);
    midnight.setHours(0, 0, 0, 0);
    if (failedRuns("evening", midnight.toISOString()) >= EVENING_TRIES || eveningPhase(now) === "on") savePlainOrder(EVENING_FAILED, now);
  }
  return [r];
}

/**
 * 20時を過ぎて順番がまだ無い時に、画面から作り始める(反映した日の夜・サーバーが止まっていた夕方)。
 * 作り始めたか、ほかの回が動いていて待つ時は true。テストの中など、自分から動かさない時は、分かる順だけを残して false
 */
export function startEvening(now = new Date()): boolean {
  if (!eveningDue(now)) return false;
  if (runningRun(now)) return true;
  if (autoOff()) {
    savePlainOrder(EVENING_FAILED, now);
    return false;
  }
  void runHourlyEvening(now).catch((e) => console.error("clone: evening failed", e instanceof Error ? e.message : e));
  return !hasOrder(localDay(now));
}

/**
 * 日付なしの仕分けの回を動かすか(#1485)。1日(東京の日)に1回。うまくいった回が今日あれば動かさない。
 * 失敗した後は6時間あける。下書きを待つ日付なしのタスクがある時だけ
 */
export function triageDue(now = new Date()): boolean {
  const last = lastActiveRun("triage");
  if (last?.status === "failed" && Date.parse(last.startedAt) + DRAFTS_RETRY_MS > now.getTime()) return false;
  if (last?.status === "ok" && tokyoDay(new Date(last.startedAt)) === tokyoDay(now)) return false;
  return triageQueue(now).length > 0;
}

/** 毎時の仕分けの回。動かさない時(鍵が無い・上限に近い)の記録は、24時間に1つだけ残す */
export async function runHourlyTriage(now = new Date()): Promise<CloneRun[]> {
  if (runningRun(now)) return [];
  const skip = skipReason(now);
  if (skip) {
    const last = lastRun("triage", "hourly");
    const skippedLately = last?.status === "skipped" && now.getTime() - Date.parse(last.startedAt) < RETRY_MS;
    return skippedLately ? [] : [recordSkip("triage", "hourly", skip, now)];
  }
  const run = claimRun("triage", "hourly", now);
  if (!run) return [];
  return [await execute(run, now)];
}

/**
 * 毎時の確かめ: 朝の報告の回 → 今夜の順番の回 → 週の回(時が来ていれば)→ 下書きの回(下書きの無い物があれば)。後ろで動かし始め、待たない。動かし始めたら true。
 * 毎時の仕事(lib/reminderJob.ts)とタイマーから呼ぶ。最初の回の印は、返る前に付く
 */
export function kickHourly(now = new Date(), opts: { evenInTests?: boolean } = {}): boolean {
  if (autoOff() && !opts.evenInTests) return false;
  ensureTimer();
  if (g.__cloneWeekly || g.__cloneHourly || g.__cloneChain) return false;
  const due = weeklyDue(now);
  const drafts = draftsDue(now);
  const asks = asksDue(now);
  const stall = stallDue(now);
  const triage = triageDue(now);
  const evening = eveningDue(now);
  if (due.busy || (!due.review && !due.wants && !drafts && !asks && !stall && !triage && !evening)) return false;
  const startedReal = Date.now();
  const clock = () => new Date(now.getTime() + (Date.now() - startedReal));
  const p = (async () => {
    const out: CloneRun[] = [];
    // 止まったタスクの朝の報告(#1754)。7時の画面とまとめに間に合うよう、いちばん先に動かす
    if (stall) out.push(...(await runHourlyStall(now)));
    // 今夜の順番(#1759)。20時までに AI の下ごしらえが届くよう、先に動かす
    if (evening) out.push(...(await runHourlyEvening(clock())));
    if (due.review || due.wants) out.push(...(await runWeekly(clock())));
    if (draftsDue(clock())) out.push(...(await runHourlyDrafts(clock())));
    // 秘書長からの質問(#1336)。下書きの後に動かす(下書きと違った物が、質問の材料になる)
    if (asksDue(clock())) out.push(...(await runHourlyAsks(clock())));
    // 日付なしの仕分けの下書き(#1485)。1日に1回
    if (triageDue(clock())) out.push(...(await runHourlyTriage(clock())));
    return out;
  })();
  g.__cloneHourly = p;
  void p
    .catch((e) => console.error("clone: hourly failed", e instanceof Error ? e.message : e))
    .finally(() => {
      g.__cloneHourly = null;
    });
  return true;
}

/** テストだけが使う: 後ろで動いている毎時の仕事を待つ */
export async function hourlyInFlight(): Promise<void> {
  await g.__cloneHourly?.catch(() => {});
}
