/**
 * 受付のチャット(#1160)が読む、タスクの外の物。どれも読むだけで、書き換えない。
 * 人間は「全文・明細まで読む」と「カレンダーは my-todo の予定」を選んだ(質問567・568。12/6)。
 *
 * - 聞き取り: 会話を探す・1件の全文(話し手つき)を読む
 * - ライフログ: 1日の記録・1週の集計。人間が記録庫の画面で AI の読む口を止めていれば読まない
 * - 家計: 直近12か月の収入・支出の合計と残高。入出金・カードの明細・分類ごとの合計・月の報告・毎日の支出
 *   (明細は家計アプリの /api/chat-read を読む。人間が質問570 で選んだ。#1162)
 * - トレード: 口座の様子・売買の記録・有効証拠金の推移・会議の情報(二人三脚のサーバーを、画面と同じ道で読む)
 * - その日の予定: タスク(時間枠つき)・日の注記と祝日・繰り返しの先の回・1か月の下書き(#1228)
 *
 * 読んだ物は Claude API へ送られ、受付の話の記録にも残る(人間はそれを知って選んだ)。
 * 1回に返す文は長さを切る。長い全文は from_char で続きを読む
 */
import { speakerLabel } from "@/components/voiceLabels";
import { getAiAliases } from "../aliases";
import { listDays } from "../days";
import { listDay } from "../lifelog/store";
import { getWeeklySettings, weekSummary } from "../lifelog/week";
import { fetchKakeiDetail, fetchKakeiDraft } from "../lifeplan/kakei";
import { listTasks, projectRecurrences, ValidationError, type Task } from "../tasks";
import { asideItems } from "../aside";
import { PLAN_DAYS, planAddDays, whyLabel } from "../monthPlan";
import { monthPlan } from "../monthPlanData";
import { readEquity, readNotes, readSummary, readTrades, tradeConfig } from "../trade/client";
import { getConversation, searchConversations } from "../voice/store";
import { nowLabel, tokyoDay } from "./time";
import { stallLines } from "../chief/stallReport";
import { eveningLines } from "../evening/draft";
import { dayTalks } from "../live/digest";

/** 1回に返す文の長さの上限(字) */
export const READ_LIMIT = 20_000;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
const json = (v: unknown) => clip(JSON.stringify(v), READ_LIMIT);
const jst = (iso: string) => nowLabel(new Date(iso));

// ---- 聞き取り ----

export function searchVoice(input: { query?: string; from?: string; to?: string }): string {
  const list = searchConversations({ q: input.query?.trim() || undefined, from: input.from, to: input.to, limit: 20 });
  if (list.length === 0) return "見つかりませんでした。";
  return list
    .map((c) => {
      const omi = c.omi[0];
      const title = c.title ?? omi?.title ?? "(題名なし)";
      const summary = c.summary ?? omi?.overview ?? c.preview;
      const hits = (c.hits ?? []).map((h) => clip(JSON.stringify(h), 160)).join(" ");
      return [`[id ${c.id}] ${jst(c.startedAt)} ${title}`, summary ? `  要約: ${clip(summary, 300)}` : null, hits ? `  当たった所: ${hits}` : null]
        .filter(Boolean)
        .join("\n");
    })
    .join("\n");
}

/** 1件の全文。from_char から READ_LIMIT 字まで。続きがあれば、次の from_char を書く */
export function getVoice(input: { id: number; from_char?: number }): string {
  const c = getConversation(input.id);
  if (!c) return `id ${input.id} の会話は見つかりませんでした。`;
  if (c.mergedInto) return `この会話は、id ${c.mergedInto} の会話に取り込まれています。そちらを読んでください。`;
  const omi = c.omi[0];
  const segs = c.segments ?? [];
  const hasUser = segs.some((s) => s.isUser);
  const body = segs.map((s) => `${speakerLabel(s, hasUser)}: ${s.text}`).join("\n");
  const start = Math.max(0, input.from_char ?? 0);
  const part = body.slice(start, start + READ_LIMIT);
  const head = [
    `[id ${c.id}] ${jst(c.startedAt)}〜${jst(c.lastAt)} ${c.title ?? omi?.title ?? "(題名なし)"}`,
    c.summary ? `聞き取りAIの要約: ${c.summary}` : null,
    omi?.overview ? `Omi の要約: ${omi.overview}` : null,
    `全文(${body.length}字のうち ${start}〜${start + part.length}字):`,
  ].filter(Boolean);
  const more = start + part.length < body.length ? `\n(続きは from_char=${start + part.length} で読む)` : "";
  return `${head.join("\n")}\n${part || "(全文はまだありません)"}${more}`;
}

// ---- ライフログ ----

export function getLifelog(input: { day?: string; week?: string }): string {
  if (!getWeeklySettings().aiRead) return "人間が、記録庫の画面で AI の読む口を止めています。ライフログは読めません。";
  if (input.day) {
    const d = listDay(input.day);
    const lines = d.events.map((e) => `${jst(e.at).slice(-5)} ${e.kind} ${JSON.stringify(e.data)}`);
    const head = [`${d.day} の記録 ${d.events.length}件`, d.health ? `健康: ${JSON.stringify(d.health)}` : null, d.mood != null ? `気分: ${d.mood}` : null].filter(Boolean);
    return clip(`${head.join("\n")}\n${lines.join("\n")}`, READ_LIMIT);
  }
  // 聞き取りの数と要点(#1203)は、人間が「聞き取りを AI に渡す」を止めていれば渡さない。
  // 気分は、受付には前から渡している(#1160)ので、forAi は使わない
  const week = weekSummary(input.week);
  return json(getWeeklySettings().voiceShare ? week : { ...week, voice: null });
}

// ---- 家計 ----

export type KakeiPart = "summary" | "transactions" | "card_lines" | "categories" | "month" | "daily";
export type KakeiRead = { part: KakeiPart; from?: string; to?: string; q?: string; category?: string; card?: string; pay_month?: string; month?: string; day?: string };

/** summary は直近12か月の合計と残高(#495 の口)。ほかは家計アプリの明細の口(#1162)を読む */
export async function getKakei(input: KakeiRead): Promise<string> {
  if (input.part === "summary") {
    const r = await fetchKakeiDraft();
    if (!r.ok) return `家計アプリを読めませんでした: ${r.error}`;
    return `${json(r.draft)}\n(直近12か月の収入・支出の合計と残高です。1件ずつの明細は part=transactions・card_lines で読めます)`;
  }
  const { part, ...rest } = input;
  const r = await fetchKakeiDetail({ kind: part, ...rest });
  if (!r.ok) return `家計アプリを読めませんでした: ${r.error}`;
  return json(r.data);
}

// ---- トレード ----

export type TradePart = "summary" | "trades" | "equity" | "notes";

export async function getTrade(input: { part: TradePart; days?: number }): Promise<string> {
  if (!tradeConfig()) return "トレードのつなぎ先が、まだ設定されていません。";
  const days = Math.min(Math.max(input.days ?? 30, 1), 365);
  try {
    const r =
      input.part === "summary"
        ? await readSummary()
        : input.part === "trades"
          ? await readTrades(days)
          : input.part === "equity"
            ? await readEquity(days)
            : await readNotes();
    return `${r.stale ? "(上限か失敗のため、前に読んだ物です)\n" : ""}${json(r.data)}`;
  } catch (e) {
    return `トレードを読めませんでした: ${e instanceof Error ? e.message : "失敗しました"}`;
  }
}

// ---- その日の予定 ----

function who(t: Task, aliases: Record<string, string>): string {
  if (t.assigneeType !== "ai") return "人間";
  return t.assigneeId ? (aliases[t.assigneeId] ?? "AI") : "AI";
}

/** 日本時間の今日と、今の時刻(0時からの分)。受付は日本時間で話す(nowLabel と同じ) */
function tokyoNow(now: number): { date: string; min: number } {
  const label = nowLabel(new Date(now));
  return { date: label.slice(0, 10), min: Number(label.slice(-5, -3)) * 60 + Number(label.slice(-2)) };
}

const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

/**
 * その日の、1か月の下書き(#1228)。今日から PLAN_DAYS 日の中の日だけ。
 * 下書きはアプリが組んだ案で、人間が確定するまでタスクは変わらない。受付が予定と取り違えないよう、1行で断る
 */
function draftLines(date: string, now: number): string[] {
  const t = tokyoNow(now);
  if (date < t.date || date > planAddDays(t.date, PLAN_DAYS - 1)) return [];
  const drafts = monthPlan(t.date, t.min).drafts.filter((d) => d.date === date);
  if (drafts.length === 0) return [];
  return [
    "下書き(アプリが組んだ案。人間が確定するまで、タスクは変わりません):",
    ...drafts.map((d) => `下書き ${hhmm(d.startMin)}〜${hhmm(d.endMin)} #${d.seq} ${d.title}(${whyLabel(d.why, d)})`),
  ];
}

export function getDay(input: { date: string }, now = Date.now()): string {
  if (!DATE.test(input.date)) throw new ValidationError("date は YYYY-MM-DD で送ってください");
  const aliases = getAiAliases();
  // タイムラインの画面は、前の日から持ち越した物も出す。ここでは、その日に日付がある物だけにする
  const d = input.date;
  const onDay = (t: Task) =>
    t.scheduledDate === d || t.dueDate === d || t.timeBlockStart?.slice(0, 10) === d || (!!t.span && !!t.scheduledDate && !!t.dueDate && t.scheduledDate <= d && d <= t.dueDate);
  const tasks = listTasks({ view: "timeline", date: input.date }).filter(onDay);
  const time = (t: Task) => (t.timeBlockStart ? `${t.timeBlockStart.slice(11, 16)}${t.timeBlockEnd ? `〜${t.timeBlockEnd.slice(11, 16)}` : ""}` : "終日");
  // 時間枠のある物を時刻順に先へ、終日の物は後ろへ(文字の順で比べる。localeCompare は記号を数字より前に置く)
  const key = (t: Task) => t.timeBlockStart ?? "\uffff";
  const sorted = [...tasks].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  // 人間が「あとで」にしまった物(#998)に印を付ける(#1226)
  const asides = asideItems(
    sorted.filter((t) => t.status !== "done" && t.status !== "archived").map((t) => t.id),
    now
  );
  const lines = sorted.map((t) => {
    const marks = [t.dueDate === input.date ? "期限" : null, t.scheduledDate === input.date ? "予定日" : null, asides.has(t.id) ? "あとで" : null].filter(Boolean).join("・");
    return `${time(t)} #${t.seq} ${t.title} [${t.status}] 担当: ${who(t, aliases)}${marks ? ` (${marks})` : ""}`;
  });
  const labels = listDays(input.date, input.date).map((d) => `${d.kind === "holiday" ? "祝日" : "注記"}: ${d.label}`);
  const recur = projectRecurrences(input.date, input.date)
    .filter((p) => p.dates.includes(input.date))
    .map((p) => `繰り返しの先の回: #${p.task.seq} ${p.task.title}`);
  // 秘書の朝の報告(#1754)。人間が「きょう聞く事」の話をした時に、自分が何を聞いたかを読めるように。今夜の順番(#1759)も添える
  const report = input.date === tokyoDay(new Date(now)) ? [...stallLines(new Date(now)), ...eveningLines(new Date(now))] : [];
  const all = [...labels, ...lines, ...draftLines(input.date, now), ...recur, ...report];
  // 人間が Claude アプリの AI と話した事の要約(#1825)。予定で字数の上限を使い切っても、話は消さない
  const talks = dayTalks(input.date);
  const plan = all.length ? clip(`${input.date} の予定\n${all.join("\n")}`, READ_LIMIT) : `${input.date} の予定はありません。`;
  return [plan, ...talks].join("\n");
}
