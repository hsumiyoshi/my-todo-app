/**
 * トレードの記録と振り返り(#892)の形と、読み方。画面でも使うので、外を読まないこのファイルに置く(読むのは client.ts)。
 *
 * 数字は「二人三脚のサーバー」から、ページを開くたびに読む(人間が決めた。#892 の回答)。
 * 金額は、このアプリのデータベースに残さない。口座の番号は、末尾3桁だけ出す。
 * 買う・売るの案や合図は出さない(サーバーの決まり AD-11)。盤面は数字だけ、AI の見解は振り返りと測った数字まで
 */

/** 口座の様子(/v/state の account。サーバーは全部を文字で返すので、数に直す) */
export interface TradeAccount {
  /** 口座の番号の末尾3桁(例「…234」) */
  login: string;
  currency: string;
  balance: number | null;
  equity: number | null;
  margin: number | null;
  freeMargin: number | null;
  profit: number | null;
  /** MT5 のサーバーの時刻と UTC の差(秒) */
  utcOffsetSec: number;
  /** 口座の様子の時刻(UTC の ISO) */
  at: string | null;
}

export interface TradePosition {
  ticket: string;
  symbol: string;
  side: "buy" | "sell" | string;
  volume: number | null;
  priceOpen: number | null;
  sl: number | null;
  tp: number | null;
  priceCurrent: number | null;
  profit: number | null;
  swap: number | null;
  /** 建てた時刻(UTC の ISO) */
  openedAt: string | null;
  /** 値の小数の桁(サーバーの文字の桁。1.10000 を 1.1 と見せないため) */
  digits: number;
}

export interface TradeOrder {
  ticket: string;
  symbol: string;
  type: string;
  volume: number | null;
  price: number | null;
  sl: number | null;
  tp: number | null;
  /** 置いた時刻(UTC の ISO) */
  placedAt: string | null;
  /** 値の小数の桁 */
  digits: number;
}

/** 損の線と目標までの残り(審査で越えると失格になる、有効証拠金の下の線) */
export interface TradeLines {
  set: boolean;
  equity?: number | null;
  target?: number | null;
  toTarget?: number | null;
  toTargetPct?: number | null;
  maxLossFloor?: number | null;
  toMaxLoss?: number | null;
  toMaxLossPct?: number | null;
  dailyFloor?: number | null;
  toDaily?: number | null;
  toDailyPct?: number | null;
  warnPct?: number | null;
}

export interface TradeAlert {
  at: string;
  ref: string;
  text: string;
}

export interface TradeSummary {
  received: boolean;
  /** 最後の便り(EA が30秒ごとに送る)から何秒 */
  ageSec: number | null;
  account: TradeAccount | null;
  positions: TradePosition[];
  orders: TradeOrder[];
  lines: TradeLines;
  alerts: TradeAlert[];
  /** 約定が全部サーバーに届いているか(古い EA だと null) */
  dealsComplete: boolean | null;
}

/** 1行の約定(/v/deals の CSV) */
export interface Deal {
  deal: string;
  positionId: string;
  /** UTC の ISO */
  at: string | null;
  symbol: string;
  type: string;
  entry: string;
  reason: string;
  volume: number;
  price: number | null;
  profit: number;
  commission: number;
  swap: number;
  fee: number;
}

/** AI の見解(/v/reviews) */
export interface Review {
  kind: "deal" | "week" | string;
  account?: string;
  positionId?: string;
  week?: string;
  text: string;
  measures: { name: string; value: number; unit?: string }[];
  createdAt: string;
  updatedAt: string;
}

/** 1回の売買(同じ position_id の約定をまとめた物) */
export interface Trade {
  positionId: string;
  symbol: string;
  /** 建てた向き(記録。案や合図ではない) */
  side: string;
  volume: number;
  openedAt: string | null;
  closedAt: string | null;
  closed: boolean;
  /** 損益(全部の行の profit+commission+swap+fee の合計。サーバーの週の表と同じ数え方) */
  pnl: number;
  /** 閉じた理由(tp・sl・client・mobile・expert・so など。閉じた行の reason) */
  closeReasons: string[];
  review: Review | null;
}

export interface EquityPoint {
  /** UTC の ISO(分まで) */
  at: string;
  equity: number;
  balance: number;
}

/** 盤面の1銘柄の数字(足の並びと金額は外す) */
export interface BoardFrame {
  close: number | null;
  atr: number | null;
  /** 直近の動きが、値幅の何倍か */
  move: number | null;
  /** 上・下・横(動きが値幅の1倍を越えたか。過ぎた動きの記録) */
  side: string | null;
  /** 直近の安値を0%・高値を100%とした今の場所 */
  pos: number | null;
}
export interface BoardSymbol {
  sym: string;
  group: string | null;
  digits: number | null;
  d1: BoardFrame | null;
  h4: BoardFrame | null;
}

export interface MarketNotes {
  updatedAt: string | null;
  symbols: { sym: string; move: string; ahead: string; up: string; down: string }[];
  glossary: { term: string; meaning: string }[];
}

/** 文字や数を数に直す(読めなければ null) */
export function num(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string" || v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** 値の文字の小数の桁の、いちばん多いもの(0 の値は数えない。上限 8) */
export function decimalsOf(...vals: unknown[]): number {
  let d = 0;
  for (const v of vals) {
    const t = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : "";
    if (!num(t)) continue;
    const m = /\.(\d+)$/.exec(t);
    if (m) d = Math.max(d, m[1].length);
  }
  return Math.min(d, 8);
}

/**
 * 5桁以上の数字の並びを、末尾3桁だけ残して伏せる(口座の番号)。
 * サーバーも伏せて返すが、アプリの側でももう一度伏せる(番号の全部を画面に出さない)
 */
export function maskDigits(s: string): string {
  return s.replace(/\d{5,}/g, (m) => `…${m.slice(-3)}`);
}

/** MT5 のサーバーの時刻「YYYY.MM.DD HH:MM:SS」を、UTC の ISO にする(offset はサーバーと UTC の差・秒) */
export function serverTimeToUtc(t: string, offsetSec: number): string | null {
  const m = /^(\d{4})\.(\d{2})\.(\d{2})(?: (\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(t.trim());
  if (!m) return null;
  const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0)) - offsetSec * 1000;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** CSV を読む(見出しの行で欄の名前を決める)。囲みの「"」と、その中の「,」と「""」を読む */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  const [head, ...body] = rows.filter((r) => r.length > 1 || r[0] !== "");
  if (!head) return [];
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), (r[i] ?? "").trim()])));
}

/** 約定の CSV の行を読む。売買(buy・sell)の行だけを残す(入金などの行は数えない) */
export function dealsFrom(rows: Record<string, string>[]): Deal[] {
  return rows
    .filter((r) => r.type === "buy" || r.type === "sell")
    .map((r) => ({
      deal: r.deal ?? "",
      positionId: r.position_id ?? "",
      at: serverTimeToUtc(r.time ?? "", num(r.server_utc_offset_sec) ?? 0),
      symbol: r.symbol ?? "",
      type: r.type,
      entry: r.entry ?? "",
      reason: r.reason ?? "",
      volume: num(r.volume) ?? 0,
      price: num(r.price),
      profit: num(r.profit) ?? 0,
      commission: num(r.commission) ?? 0,
      swap: num(r.swap) ?? 0,
      fee: num(r.fee) ?? 0,
    }));
}

const OUT = ["out", "out_by", "inout"];
const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * 約定を、1回の売買(同じ position_id)にまとめる。新しく建てた順。
 * 損益は、その売買の全部の行の profit+commission+swap+fee。少しずつ閉じた時は、閉じた行が2本以上になる
 */
export function tradesFrom(deals: Deal[], reviews: Review[] = []): Trade[] {
  const byPos = new Map<string, Deal[]>();
  for (const d of deals) byPos.set(d.positionId, [...(byPos.get(d.positionId) ?? []), d]);
  const reviewOf = new Map(reviews.filter((r) => r.kind === "deal" && r.positionId).map((r) => [r.positionId!, r]));
  const out: Trade[] = [];
  for (const [positionId, list] of byPos) {
    const sorted = [...list].sort((a, b) => (a.at ?? "").localeCompare(b.at ?? ""));
    const ins = sorted.filter((d) => d.entry === "in");
    const outs = sorted.filter((d) => OUT.includes(d.entry));
    const inVol = ins.reduce((s, d) => s + d.volume, 0);
    const outVol = outs.reduce((s, d) => s + d.volume, 0);
    const first = ins[0] ?? sorted[0];
    out.push({
      positionId,
      symbol: first.symbol,
      side: first.type,
      volume: round2(inVol || first.volume),
      openedAt: first.at,
      closedAt: outs.length ? outs[outs.length - 1].at : null,
      closed: outs.length > 0 && outVol >= inVol - 1e-9,
      pnl: round2(sorted.reduce((s, d) => s + d.profit + d.commission + d.swap + d.fee, 0)),
      closeReasons: [...new Set(outs.map((d) => d.reason).filter(Boolean))],
      review: reviewOf.get(positionId) ?? null,
    });
  }
  return out.sort((a, b) => (b.openedAt ?? "").localeCompare(a.openedAt ?? ""));
}

/** 有効証拠金の CSV を、線を引く点にする(UTC の分・有効証拠金・残高) */
export function equityFrom(rows: Record<string, string>[]): EquityPoint[] {
  const out: EquityPoint[] = [];
  for (const r of rows) {
    const eq = num(r.equity);
    const bal = num(r.balance);
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(r.minute_utc ?? "") || eq === null || bal === null) continue;
    out.push({ at: `${r.minute_utc}:00.000Z`, equity: eq, balance: bal });
  }
  return out;
}

/** /v/state を読む(数に直し、口座の番号を伏せ、時刻を UTC にする) */
export function summaryFrom(raw: unknown): TradeSummary {
  const r = (raw ?? {}) as Record<string, unknown>;
  const empty: TradeSummary = { received: false, ageSec: null, account: null, positions: [], orders: [], lines: { set: false }, alerts: [], dealsComplete: null };
  if (r.received === false || typeof r !== "object") return empty;
  const a = (r.account ?? {}) as Record<string, string>;
  const offset = num(a.server_utc_offset_sec) ?? 0;
  const s = (v: unknown) => (typeof v === "string" ? v : v === undefined || v === null ? "" : String(v));
  const account: TradeAccount | null = r.account
    ? {
        login: maskDigits(s(a.login)),
        currency: s(a.currency) || "USD",
        balance: num(a.balance),
        equity: num(a.equity),
        margin: num(a.margin),
        freeMargin: num(a.free_margin),
        profit: num(a.profit),
        utcOffsetSec: offset,
        at: serverTimeToUtc(s(a.time), offset),
      }
    : null;
  const positions = (Array.isArray(r.positions) ? r.positions : []).map((p: Record<string, string>) => ({
    ticket: s(p.ticket),
    symbol: s(p.symbol),
    side: s(p.side),
    volume: num(p.volume),
    priceOpen: num(p.price_open),
    sl: num(p.sl) || null,
    tp: num(p.tp) || null,
    priceCurrent: num(p.price_current),
    profit: num(p.profit),
    swap: num(p.swap),
    openedAt: serverTimeToUtc(s(p.time), offset),
    digits: decimalsOf(p.price_open, p.price_current, p.sl, p.tp),
  }));
  const orders = (Array.isArray(r.orders) ? r.orders : []).map((o: Record<string, string>) => ({
    ticket: s(o.ticket),
    symbol: s(o.symbol),
    type: s(o.type),
    volume: num(o.volume),
    price: num(o.price),
    sl: num(o.sl) || null,
    tp: num(o.tp) || null,
    placedAt: serverTimeToUtc(s(o.time_setup), offset),
    digits: decimalsOf(o.price, o.sl, o.tp),
  }));
  const l = (r.lines ?? {}) as Record<string, unknown>;
  const lines: TradeLines = l.set
    ? {
        set: true,
        equity: num(l.equity),
        target: num(l.target),
        toTarget: num(l.to_target),
        toTargetPct: num(l.to_target_pct),
        maxLossFloor: num(l.max_loss_floor),
        toMaxLoss: num(l.to_max_loss),
        toMaxLossPct: num(l.to_max_loss_pct),
        dailyFloor: num(l.daily_floor),
        toDaily: num(l.to_daily),
        toDailyPct: num(l.to_daily_pct),
        warnPct: num(l.warn_pct),
      }
    : { set: false };
  const alerts = (Array.isArray(r.alerts) ? r.alerts : []).map((x: Record<string, string>) => ({ at: s(x.at), ref: maskDigits(s(x.ref)), text: maskDigits(s(x.text)) }));
  const deals = (r.deals ?? {}) as Record<string, unknown>;
  return {
    received: true,
    ageSec: num(r.age_sec),
    account,
    positions,
    orders,
    lines,
    alerts,
    dealsComplete: typeof deals.complete === "boolean" ? deals.complete : null,
  };
}

/** /v/reviews を読む(口座の番号は伏せる) */
export function reviewsFrom(raw: unknown): Review[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((r) => r && typeof r === "object" && typeof (r as Review).text === "string")
    .map((r: Record<string, unknown>) => ({
      kind: String(r.kind ?? ""),
      account: typeof r.account === "string" ? maskDigits(r.account) : undefined,
      positionId: typeof r.position_id === "string" ? r.position_id : undefined,
      week: typeof r.week === "string" ? r.week : undefined,
      text: String(r.text),
      measures: (Array.isArray(r.measures) ? r.measures : [])
        .filter((m: Record<string, unknown>) => typeof m?.name === "string" && typeof m?.value === "number")
        .map((m: Record<string, unknown>) => ({ name: m.name as string, value: m.value as number, unit: typeof m.unit === "string" ? m.unit : undefined })),
      createdAt: String(r.created_at ?? ""),
      updatedAt: String(r.updated_at ?? ""),
    }));
}

/** 盤面(/v/board)を、銘柄ごとの数字だけにする(足の並び・金額・設定は外す) */
export function boardFrom(raw: unknown): { today: string | null; symbols: BoardSymbol[] } {
  const r = (raw ?? {}) as Record<string, unknown>;
  const frame = (f: unknown): BoardFrame | null => {
    if (!f || typeof f !== "object") return null;
    const x = f as Record<string, unknown>;
    return { close: num(x.close), atr: num(x.atr), move: num(x.move), side: typeof x.side === "string" ? x.side : null, pos: num(x.pos) };
  };
  const symbols = (Array.isArray(r.symbols) ? r.symbols : [])
    .filter((s: Record<string, unknown>) => typeof s?.sym === "string")
    .map((s: Record<string, unknown>) => ({
      sym: s.sym as string,
      group: typeof s.group === "string" ? s.group : null,
      digits: num(s.digits),
      d1: frame(s.D1),
      h4: frame(s.H4),
    }));
  return { today: typeof r.today === "string" ? r.today : null, symbols };
}

/** 会議の情報(/v/notes)を読む */
export function notesFrom(raw: unknown): MarketNotes {
  const r = (raw ?? {}) as Record<string, unknown>;
  const sym = (r.symbols && typeof r.symbols === "object" ? r.symbols : {}) as Record<string, Record<string, unknown>>;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  return {
    updatedAt: typeof r.updated_at === "string" ? r.updated_at : null,
    symbols: Object.entries(sym).map(([k, v]) => ({ sym: k, move: str(v?.move), ahead: str(v?.ahead), up: str(v?.up), down: str(v?.down) })),
    glossary: (Array.isArray(r.glossary) ? r.glossary : [])
      .filter((g: Record<string, unknown>) => typeof g?.term === "string")
      .map((g: Record<string, unknown>) => ({ term: g.term as string, meaning: str(g.meaning) })),
  };
}

/** 週のまとめは、新しい週から */
export const weekReviews = (reviews: Review[]) => reviews.filter((r) => r.kind === "week").sort((a, b) => (b.week ?? "").localeCompare(a.week ?? ""));
