import type { EquityPoint, Trade } from "@/lib/trade/model";

/**
 * トレードの記録と振り返り(#892)の画面で、数と時刻を短く出す。画面の外でも試せるように、部品から分けて置く
 */

// 書式の道具は1回だけ作って使い回す(#1072)。toLocaleString は呼ぶたびに作り直すので、行が数百あると重い
const MONEY = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const JST_SHORT = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** 金額: 1,234.50(小数2桁)。無ければ「—」 */
export function money(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  return MONEY.format(n);
}

/** 損益: +12.50 / −3.20(符号を付ける) */
export function signed(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  const s = money(Math.abs(n));
  return n > 0 ? `+${s}` : n < 0 ? `−${s}` : s;
}

/** 日本時間の「11/27 14:05」 */
export function jstShort(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return JST_SHORT.format(d);
}

/** 保有の長さ: 45分・6時間・2日 */
export function holdLabel(from: string | null, to: string | null, now = Date.now()): string {
  if (!from) return "—";
  const ms = (to ? Date.parse(to) : now) - Date.parse(from);
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const min = Math.round(ms / 60_000);
  if (min < 60) return `${min}分`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h}時間`;
  return `${Math.round(h / 24)}日`;
}

/** 秒前の言葉: 8秒前・3分前・2時間前 */
export function agoLabel(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return "—";
  if (sec < 60) return `${Math.round(sec)}秒前`;
  if (sec < 3600) return `${Math.round(sec / 60)}分前`;
  return `${Math.round(sec / 3600)}時間前`;
}

/** 閉じた売買の数え(記録の数字。案や合図ではない) */
export function tradeStats(trades: Trade[]): { count: number; wins: number; losses: number; total: number; open: number } {
  const closed = trades.filter((t) => t.closed);
  const total = Math.round(closed.reduce((s, t) => s + t.pnl, 0) * 100) / 100;
  return { count: closed.length, wins: closed.filter((t) => t.pnl > 0).length, losses: closed.filter((t) => t.pnl < 0).length, total, open: trades.length - closed.length };
}

/** 線を引く範囲。点と、横に引く線(損の線・目標)が全部入るように、上下に少し余白を足す */
export function chartRange(points: EquityPoint[], extra: (number | null | undefined)[]): { min: number; max: number } | null {
  const vals = [...points.flatMap((p) => [p.equity, p.balance]), ...extra.filter((v): v is number => typeof v === "number" && Number.isFinite(v))];
  if (!vals.length) return null;
  let min = Math.min(...vals);
  let max = Math.max(...vals);
  if (min === max) {
    min -= 1;
    max += 1;
  }
  const pad = (max - min) * 0.06;
  return { min: min - pad, max: max + pad };
}

/** 向きの言葉(過ぎた売買の記録) */
export const sideLabel = (s: string) => (s === "buy" ? "買い" : s === "sell" ? "売り" : s);

/** 置いてある注文の種類の言葉 */
const ORDERS: Record<string, string> = {
  buy_limit: "買いの指値",
  sell_limit: "売りの指値",
  buy_stop: "買いの逆指値",
  sell_stop: "売りの逆指値",
  buy_stop_limit: "買いの逆指値(指値付き)",
  sell_stop_limit: "売りの逆指値(指値付き)",
};
export const orderLabel = (t: string) => ORDERS[t] ?? t;

/** 値(銘柄の桁のまま。無ければ —) */
export const priceText = (n: number | null | undefined, digits: number) => (typeof n === "number" && Number.isFinite(n) ? n.toFixed(digits) : "—");

/** 閉じた理由の言葉 */
const REASONS: Record<string, string> = { tp: "利確", sl: "損切り", client: "手で(PC)", mobile: "手で(スマホ)", web: "手で(ウェブ)", expert: "EA", so: "強制決済" };
export const reasonLabel = (r: string) => REASONS[r] ?? r;
