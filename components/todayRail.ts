import { datedOn, type DatedItem } from "@/lib/datedItems";
import type { ApiTask } from "./types";

/**
 * どの画面にも出す「今日のタイムライン」(#732)の決まり。
 * 人間は「当日のタイムラインを常に画面のどこかに表示してほしい。タイムライン以外の画面で見れないのが不便」と頼んだ。
 * 日のタイムラインと同じ物を、小さく並べる。
 * PC の右の列では、マウスで運ぶ・長さを変える・時刻の無い札に時刻を付けられる(#1123。決まりは lib/blockResize.ts)。
 * スマホの下からの欄は、見るだけ
 */

/** 時刻の書き方「2026-11-18T09:30:00」から、0時からの分 */
export const minuteOf = (local: string) => Number(local.slice(11, 13)) * 60 + Number(local.slice(14, 16));

/** 終わりの無い予定の長さ(日のタイムラインと同じ 60分) */
export const DEFAULT_MIN = 60;
export const DAY_MIN = 24 * 60;

export interface RailBlock {
  task: ApiTask;
  start: number;
  end: number;
  /** 重なる予定を横に並べる時の列と、列の数 */
  lane: number;
  lanes: number;
  /** 繰り返しの先の回(まだ作られていない。点線で出す) */
  ghost: boolean;
  done: boolean;
}

/**
 * その日の時間枠。Archive は出さない。終わりが次の日なら、その日の 24:00 で切る。
 * 重なる予定は、日のタイムラインと同じく、空いている列へ順に入れる
 */
export function railBlocks(tasks: ApiTask[], ghosts: ApiTask[], date: string): RailBlock[] {
  const items = [
    ...tasks.filter((t) => t.status !== "archived").map((t) => ({ t, ghost: false })),
    ...ghosts.map((t) => ({ t, ghost: true })),
  ]
    .filter(({ t }) => t.timeBlockStart?.startsWith(date))
    .map(({ t, ghost }) => {
      const start = minuteOf(t.timeBlockStart!);
      const rawEnd = t.timeBlockEnd ? (t.timeBlockEnd.startsWith(date) ? minuteOf(t.timeBlockEnd) : DAY_MIN) : start + DEFAULT_MIN;
      const end = Math.min(DAY_MIN, Math.max(rawEnd, start + 15));
      return { task: t, start, end, ghost, done: t.status === "done", lane: 0, lanes: 1 };
    })
    .sort((a, b) => a.start - b.start || b.end - a.end);
  const laneEnds: number[] = [];
  for (const b of items) {
    let lane = laneEnds.findIndex((end) => end <= b.start);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(0);
    }
    laneEnds[lane] = b.end;
    b.lane = lane;
  }
  for (const b of items) {
    let lanes = b.lane + 1;
    for (const o of items) if (o !== b && o.start < b.end && b.start < o.end) lanes = Math.max(lanes, o.lane + 1);
    b.lanes = lanes;
  }
  return items;
}

/** その日の時刻の無い予定(予定日・締切)。済んだ物と Archive は出さない(日のタイムラインの終日の行と同じ) */
export function railAllDay(tasks: ApiTask[], date: string): DatedItem<ApiTask>[] {
  return datedOn(tasks, date).filter((it) => it.task.status !== "done" && it.task.status !== "archived");
}

/**
 * 今の予定と、次の予定(スマホの1行に出す)。済んだ物と繰り返しの先の回は数えない。
 * 今 = 始まり ≦ 今 < 終わり。次 = 今より後に始まる、いちばん早い物
 */
export function nowAndNext(blocks: RailBlock[], nowMin: number): { now: RailBlock[]; next: RailBlock | null } {
  const live = blocks.filter((b) => !b.done && !b.ghost);
  const now = live.filter((b) => b.start <= nowMin && nowMin < b.end);
  const next = live.filter((b) => b.start > nowMin).sort((a, b) => a.start - b.start)[0] ?? null;
  return { now, next };
}

/** 「9:30」 */
export const hm = (min: number) => `${Math.floor(min / 60)}:${String(min % 60).padStart(2, "0")}`;

/** 出さない画面。日のタイムラインには、同じ物が大きく出ている。ログインの前は読めない */
export function railHidden(pathname: string): boolean {
  return pathname.startsWith("/timeline") || pathname.startsWith("/login");
}

/** 開いている(PC の右の列を出している)かを、端末に覚える鍵。はじめは開く */
export const RAIL_OPEN_KEY = "today-rail-open";
