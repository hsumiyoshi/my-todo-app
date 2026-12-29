/**
 * 完了した後のやり取り(#1816)。画面とサーバーの両方が使う。
 *
 * 前は、完了したタスクに「AI に送る」で書いても、AI が作業を始めるまで完了のままだった(#1792)。AI がコメントで答えるだけの
 * やり取りでは、何往復しても完了のままで、答えが届いても「あなたの番」に出なかった。
 * 今は、送った時に完了から Todo に戻し、AI が答えたら報告待ちにする。人間が「完了にする」を選ぶと、完了に戻る。
 *
 * 話をしただけで、作業はやり直していない。なので、元の完了の記録を控え、完了に戻す時に元へ戻す(完了した日と集計を動かさない)。
 * AI が作業を始めた時・人間が置き場を変えた時は、やり直しになるので、控えを捨てる(次に完了にした日が、新しい完了日になる)
 */

/**
 * 話をする間は外す欄。日付を残すと、終わった物が締切の知らせ・今日の案・カレンダーの先の回に出る(先の日付なら、先送りとして隠れる)。
 * 待ち相手を残すと「他者待ち」と出る。話の間に人間が付けた日付は、付けたとおりに働く
 */
const PUT = ["dueDate", "scheduledDate", "waitingFor"] as const;
type PutKey = (typeof PUT)[number];
const RECORD = ["completedAt", "completedBy", "reviewedAt", "reviewedBy", "reportedAt", "reportedBy"] as const;
type RecordKey = (typeof RECORD)[number];

/** 控え。完了の記録と、話をする間だけ外した欄 */
export type Talk = Record<RecordKey, string | null> & {
  /** やり取りを始めた時刻 */
  at: string;
  put: Partial<Record<PutKey, string>>;
};

type Row = { [K in RecordKey | PutKey]?: string | null };

const text = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

export function readTalk(raw: string | null | undefined): Talk | null {
  if (!raw) return null;
  try {
    const d = JSON.parse(raw) as Record<string, unknown>;
    const at = text(d.at);
    if (!at) return null;
    const put = (d.put ?? {}) as Record<string, unknown>;
    return {
      ...(Object.fromEntries(RECORD.map((k) => [k, text(d[k])])) as Record<RecordKey, string | null>),
      at,
      put: Object.fromEntries(PUT.flatMap((k) => (text(put[k]) ? [[k, text(put[k])!]] : []))),
    };
  } catch {
    return null;
  }
}

/** 完了から戻す時の控え。予定日・締切・待ち相手も控える */
export function takeTalk(row: Row, now: string): Talk {
  return {
    ...(Object.fromEntries(RECORD.map((k) => [k, row[k] ?? null])) as Record<RecordKey, string | null>),
    at: now,
    put: Object.fromEntries(PUT.flatMap((k) => (row[k] ? [[k, row[k]!]] : []))),
  };
}

/** 外した欄を戻す。話の間に人間が付け直した物は、そのまま使う。待ち相手は、完了に戻す時だけ(作業を始める物に付けると、他者待ちになる) */
export const talkPutBack = (talk: Talk, row: Row, closing: boolean): Partial<Record<PutKey, string>> =>
  Object.fromEntries(PUT.flatMap((k) => (talk.put[k] && !row[k] && (closing || k !== "waitingFor") ? [[k, talk.put[k]!]] : [])));

/** 控えた完了の記録。報告待ちを閉じた時は、選んだ事の記録(検収)は新しい物を使う */
export const talkRecord = (talk: Talk, picked: boolean): Partial<Record<RecordKey, string | null>> =>
  Object.fromEntries(RECORD.filter((k) => !picked || k.startsWith("completed")).map((k) => [k, talk[k]]));

/**
 * 終わった物として扱うか(前提・計画の進み具合)。話をしただけで、作業は終わったまま。
 * 開いた物に数えると、これを前提にするタスクが「前提待ち」に戻り、計画の済んだ数が減る
 */
export const settled = (t: { status: string; talk?: unknown }): boolean => t.status === "done" || t.status === "archived" || !!t.talk;

/** 話をしている間の1行(タスクの詳細) */
export const talkLine = (talk: Talk, day: (iso: string) => string): string =>
  `完了した後のやり取りです。終わったら、完了にしてください${talk.completedAt ? `(完了した日は ${day(talk.completedAt)} のままです)` : ""}`;
