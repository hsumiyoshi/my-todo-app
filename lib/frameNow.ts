import { nextSlot, slotAt, type FrameSettings, type NextSlot } from "./frameRules";
import { rankTurns, type Rankable, type TurnTier } from "./turnRank";

/**
 * カテゴリの枠(#640)の「いま」: 今の枠・カテゴリの列・枠に重なる予定を、見ている人の時計から決める。
 * 「今日」と「今の時刻」は端末で決まるので、画面で計算する。ここには、時計を受け取る決まりだけを置く(テストから時刻を渡せる)
 */

export interface QueueTask extends Rankable {
  id: string;
  title: string;
  categoryId: string | null;
  /** 時間枠(その端末の時刻。"YYYY-MM-DDTHH:MM:SS")。時刻の決まった予定 */
  timeBlockStart: string | null;
  timeBlockEnd: string | null;
}

/** 見ている人の「今」。date は YYYY-MM-DD、day は 0=日〜6=土、minutes は0時からの分 */
export interface Clock {
  date: string;
  day: number;
  minutes: number;
}

export function clockOf(d: Date): Clock {
  const z = (n: number) => String(n).padStart(2, "0");
  return { date: `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`, day: d.getDay(), minutes: d.getHours() * 60 + d.getMinutes() };
}

const stamp = (c: Clock) => `${c.date}T${String(Math.floor(c.minutes / 60)).padStart(2, "0")}:${String(c.minutes % 60).padStart(2, "0")}`;
const blockMin = (iso: string) => Number(iso.slice(11, 13)) * 60 + Number(iso.slice(14, 16));

/**
 * 列に入れるか。時刻の決まった予定(時間枠)は、その時刻が過ぎるまで列に入れない(枠より先に、その時刻でやる物)。
 * 終わりの時刻を過ぎても済んでいない物は、やり残しとして列に戻す
 */
export function inQueue(t: Pick<QueueTask, "timeBlockStart" | "timeBlockEnd">, now: Clock): boolean {
  const end = t.timeBlockEnd ?? t.timeBlockStart;
  return !end || end.slice(0, 16) <= stamp(now);
}

/** カテゴリの列: そのカテゴリの、列に入れる物を、やる順(lib/turnRank.ts。依存図と同じ)に並べる */
export function frameQueue<T extends QueueTask>(tasks: T[], categoryId: string, now: Clock): { node: T; tier: TurnTier }[] {
  return rankTurns(tasks.filter((t) => t.categoryId === categoryId && inQueue(t, now)), now.date);
}

export interface FixedBlock {
  id: string;
  seq: number | null;
  title: string;
  startMin: number;
  endMin: number;
}

/**
 * 枠の時間に重なる、時刻の決まった予定(今日の分。カテゴリは問わない)。予定を先に扱うので、枠の中で先に見せる。
 * もう終わった時刻の物は出さない(列に戻っている)。始まりの早い順
 */
export function blocksIn(tasks: QueueTask[], now: Clock, startMin: number, endMin: number): FixedBlock[] {
  return tasks
    .filter((t) => t.timeBlockStart?.slice(0, 10) === now.date && !inQueue(t, now))
    .map((t) => {
      const from = blockMin(t.timeBlockStart!);
      const to = t.timeBlockEnd?.slice(0, 10) === now.date ? blockMin(t.timeBlockEnd) : from;
      return { id: t.id, seq: t.seq, title: t.title, startMin: from, endMin: Math.max(to, from) };
    })
    .filter((b) => b.startMin < endMin && (b.endMin > startMin || b.startMin >= startMin))
    .sort((a, b) => a.startMin - b.startMin || (a.seq ?? 0) - (b.seq ?? 0));
}

export type FrameState =
  /** 枠の時間の中 */
  | { kind: "now"; categoryId: string; startMin: number; endMin: number; leftMin: number }
  /** 手で始めた(枠の中でも外でも) */
  | { kind: "manual"; categoryId: string }
  /** 枠の外。次の枠がある */
  | { kind: "next"; next: NextSlot }
  /** 枠を1つも決めていない */
  | { kind: "none" };

/**
 * 画面に出す様子。手で始めたカテゴリ(manualId)がある間は、枠の中でも外でも、そのカテゴリを出す(時刻がずれた日のため)。
 * 無いカテゴリを指していれば、手で始めていない物として扱う
 */
export function frameState(s: FrameSettings, now: Clock, manualId: string | null): FrameState {
  if (manualId && s.categories.some((c) => c.id === manualId)) return { kind: "manual", categoryId: manualId };
  const at = slotAt(s, now.day, now.minutes);
  if (at) return { kind: "now", categoryId: at.slot.categoryId, startMin: at.startMin, endMin: at.endMin, leftMin: at.endMin - now.minutes };
  const next = nextSlot(s, now.day, now.minutes);
  return next ? { kind: "next", next } : { kind: "none" };
}

/** 0時からの分を "21:05" の形にする */
export function clockLabel(min: number): string {
  return `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
}

/** 次の枠の日を「今日」「明日」「土曜」のように言う */
export function dayAheadLabel(daysAhead: number, day: number): string {
  if (daysAhead === 0) return "今日";
  if (daysAhead === 1) return "明日";
  return `${["日", "月", "火", "水", "木", "金", "土"][(day + daysAhead) % 7]}曜`;
}
