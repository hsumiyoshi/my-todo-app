/**
 * 受付の札の時刻(#1510)。人間が「12/19 10:00-11:00 ピアノ」と言っても、札には予定日と見積もりしか入らなかった。
 *
 * - 札の欄は1つ(time)。「10:00-11:00」か、始まりだけの「10:00」を書く。直す札は none で時刻を外す
 *   - strict の道具の省ける欄は、全部の道具で合わせて24まで(#1163)。今は21。始まりと終わりを別の欄にすると、
 *     2つの札で4つ増えて25になり、話しかけのたびに 400 で断られる(v278 で受付が止まった)。1つの欄なら23
 * - 見積もりとの食い違いは、アプリの決まり(lib/tasks.ts の syncEstimateWithBlock。見積もりと時間枠の長さは同じ値)に揃える
 *   - 終わりまで書いた時は、見積もりを時刻の長さにする。札の見積もりが違えば、札を断って受付に直させる
 *   - 始まりだけの時は、見積もりがあれば、終わりを「始まり + 見積もり」にする(その日の24:00で頭打ち)。無ければ始まりだけ
 */
import { ValidationError } from "../tasks";

/** 時刻を外す印(直す札だけ) */
export const SLOT_NONE = "none";

/** 0:00 から数えた分。end が null なら始まりだけ */
export interface Slot {
  start: number;
  end: number | null;
}

/** タスクに置く時間枠(YYYY-MM-DDTHH:MM:00)と、そのときの見積もり(分) */
export interface SlotBlock {
  start: string;
  end: string | null;
  estimate: number | null;
}

const DAY_END = 24 * 60;

/** 人間の書き方の揺れ(全角・「〜」・「時」・空白)を寄せる */
function normalize(raw: string): string {
  return raw
    .normalize("NFKC")
    .replace(/\s+/g, "")
    .replace(/[〜~–—―ー−]/g, "-")
    .replace(/時/g, ":")
    .replace(/:-/g, ":00-")
    .replace(/:$/, ":00");
}

/** 「10:00-11:00」「10:00」を読む。読めない・終わりが始まりより前の時は、受付が直せる訳を付けて断る */
export function parseSlot(raw: string): Slot {
  const s = normalize(raw);
  const m = /^(\d{1,2}):(\d{2})(?:-(\d{1,2}):(\d{2}))?$/.exec(s);
  const bad = () => new ValidationError(`時刻「${raw}」を読めません。「10:00-11:00」か、始まりだけの「10:00」(24時間の形)で書いてください`);
  if (!m) throw bad();
  const sh = Number(m[1]);
  const sm = Number(m[2]);
  if (sh > 23 || sm > 59) throw bad();
  const start = sh * 60 + sm;
  if (m[3] === undefined) return { start, end: null };
  const eh = Number(m[3]);
  const em = Number(m[4]);
  if (em > 59 || eh > 24 || (eh === 24 && em > 0)) throw bad();
  const end = eh * 60 + em;
  if (end <= start) throw new ValidationError(`時刻「${raw}」は、終わりが始まりより前です。日をまたぐ時刻は置けません`);
  return { start, end };
}

const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
const at = (date: string, min: number) => `${date}T${hhmm(min)}:00`;
/** 時間枠の時刻(YYYY-MM-DDTHH:MM:SS)を、その日の 0:00 から数えた分にする */
export const minutesOf = (iso: string) => Number(iso.slice(11, 13)) * 60 + Number(iso.slice(14, 16));

/**
 * その日に置く時間枠を決める。estimate は、始まりだけの時に終わりを決めるのに使う見積もり(分)。
 * 返す estimate は、置いた後の見積もり(終わりがあれば枠の長さ。無ければ渡した見積もり)
 */
export function slotBlock(date: string, slot: Slot, estimate: number | null): SlotBlock {
  const endMin = slot.end ?? (estimate && estimate > 0 ? Math.min(slot.start + estimate, DAY_END) : null);
  return {
    start: at(date, slot.start),
    end: endMin === null ? null : at(date, endMin),
    estimate: endMin === null ? estimate : endMin - slot.start,
  };
}

/** 時間枠を、見積もりに合わせて終わりだけ動かす(見積もりだけを変えた時。アプリの syncEstimateWithBlock と同じ) */
export function stretchBlock(start: string, estimate: number): string {
  return at(start.slice(0, 10), Math.min(minutesOf(start) + estimate, DAY_END));
}

/** 札に出す形。「12/19 10:00〜11:00」。始まりだけなら「12/19 10:00〜」 */
export function blockText(start: string, end: string | null): string {
  const d = `${Number(start.slice(5, 7))}/${Number(start.slice(8, 10))}`;
  return `${d} ${start.slice(11, 16)}〜${end ? end.slice(11, 16) : ""}`;
}

/** 札の見積もりが、終わりまで書いた時刻の長さと違えば、受付に直させる訳 */
export function assertEstimateFits(slot: Slot, estimate: number | undefined | null): void {
  if (slot.end === null || estimate === undefined || estimate === null) return;
  const len = slot.end - slot.start;
  if (estimate !== len) {
    throw new ValidationError(
      `時刻の長さ(${len}分)と見積もり(${estimate}分)が違います。終わりまで書いた時刻があれば、見積もりは時刻の長さになります。estimate_min を外すか、時刻に合わせて出し直してください`
    );
  }
}
