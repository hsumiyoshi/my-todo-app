/**
 * ブックマーク(#518)の形と、送られた欄の確かめ方。画面でも使うので、台帳を読まないこのファイルに置く(読み書きは store.ts)
 */

export interface Bookmark {
  id: number;
  title: string;
  url: string;
  /** 一言の説明 */
  note: string | null;
  /** いつ開くか(#891) */
  openWhen: string | null;
  /** いまの状態(#891。足したAIが、区切りごとに書き直す) */
  state: string | null;
  /** いまの状態を最後に書いた時刻(#1018。同じ文で書き直しても進む。ページを直した日とは別) */
  stateAt: string | null;
  /** 使える・準備中・しまった(#891) */
  phase: BookmarkPhase;
  /** ページそのものを最後に直した日 YYYY-MM-DD(#891。この行を直した日ではない) */
  pageUpdatedOn: string | null;
  /** 棚。入口のページで、同じ棚の物を1つの見出しの下に並べる(#891) */
  shelf: string | null;
  /** 棚の入口(#1018)。棚の先頭に置き、「入口」の印を付ける */
  entrance: boolean;
  /** アプリのメニューに出す時の名前(#1936)。null なら出さない */
  menu: string | null;
  /** 関係するタスク(#891) */
  taskId: string | null;
  /** 関係するタスクの番号と題名(一覧で付ける。消したタスクなら null) */
  task?: { id: string; seq: number | null; title: string } | null;
  createdAt: string;
  /** 足した人(human か ai:<名前>) */
  createdBy: string;
  updatedAt: string;
  updatedBy: string;
}

/**
 * ページの状態(#891)。入口のページで、使える物・準備中の物を棚に並べ、しまった物は下に畳む
 */
export const PHASES = { live: "使える", wip: "準備中", shelved: "しまった" } as const;
export type BookmarkPhase = keyof typeof PHASES;

/** いまの状態を、この日数より長く書き直していないと、カードに「古い」の印を付ける(#1018) */
export const STATE_STALE_DAYS = 14;

/** 文の長さの上限 */
export const LIMITS = { title: 100, url: 2000, note: 300, openWhen: 100, state: 140, shelf: 20, menu: 12 } as const;
/** メニューに出せる数(#1936)。メニューの行は画面の入口なので、増やしすぎない */
export const MENU_MAX = 5;

export class BookmarkInputError extends Error {}

export interface BookmarkInput {
  title?: string;
  url?: string;
  note?: string | null;
  openWhen?: string | null;
  state?: string | null;
  phase?: BookmarkPhase;
  pageUpdatedOn?: string | null;
  shelf?: string | null;
  entrance?: boolean;
  menu?: string | null;
  /** 関係するタスク。番号(880・"#880")か id。null で外す。読み替えは store.ts(台帳を読む) */
  task?: { seq: number } | { id: string } | null;
}

/**
 * http・https の URL だけを受ける。javascript: などは、画面で押すと中で動くので断る。
 * 前後の空白は落とす。途中に空白や制御文字がある物は、貼り間違いとして断る
 */
export function cleanUrl(v: unknown): string {
  if (typeof v !== "string" || v.trim() === "") throw new BookmarkInputError("URL を書いてください");
  const t = v.trim();
  if (t.length > LIMITS.url) throw new BookmarkInputError(`URL は${LIMITS.url}字までです`);
  if (!/^https?:\/\//i.test(t) || /[\s\u0000-\u001f\u007f]/u.test(t)) throw new BookmarkInputError("URL は http:// か https:// で始まる形で書いてください");
  let host = "";
  try {
    host = new URL(t).hostname;
  } catch {
    host = "";
  }
  if (!host) throw new BookmarkInputError("URL が読めません");
  return t;
}

/** 題名が無い時に出す名前(URL の場所。例: claude.ai) */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

const FIELD_NAMES = { title: "題名", note: "説明", openWhen: "いつ開くか", state: "いまの状態", shelf: "棚", menu: "メニューに出す名前" } as const;

function text(field: keyof typeof FIELD_NAMES, v: unknown): string | null {
  if (v === undefined || v === null || (typeof v === "string" && v.trim() === "")) return null;
  const name = FIELD_NAMES[field];
  if (typeof v !== "string") throw new BookmarkInputError(`${name}は文字で送ってください`);
  // 棚は見出し、メニューの名前は行の名前なので、1行にする。ほかの欄の改行は、そのまま残す
  const t = field === "shelf" || field === "menu" ? v.trim().replace(/\s+/g, " ") : v.trim();
  if (t.length > LIMITS[field]) throw new BookmarkInputError(`${name}は${LIMITS[field]}字までです`);
  return t;
}

/** ページを最後に直した日。YYYY-MM-DD の、ある日だけ(空で消す) */
export function cleanDay(v: unknown): string | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v.trim())) throw new BookmarkInputError("最後に直した日は YYYY-MM-DD で書いてください(例: 2026-11-27)");
  const d = v.trim();
  const t = new Date(`${d}T00:00:00Z`);
  if (Number.isNaN(t.getTime()) || t.toISOString().slice(0, 10) !== d) throw new BookmarkInputError(`${d} という日はありません`);
  return d;
}

export function cleanPhase(v: unknown): BookmarkPhase {
  if (typeof v === "string" && Object.hasOwn(PHASES, v)) return v as BookmarkPhase;
  throw new BookmarkInputError(`状態は ${Object.entries(PHASES).map(([k, l]) => `${k}(${l})`).join("・")} のどれかで送ってください`);
}

/** 関係するタスク。番号(880・"#880")か id。空か null で外す */
export function cleanTaskRef(v: unknown): { seq: number } | { id: string } | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v === "number" && Number.isInteger(v) && v > 0) return { seq: v };
  if (typeof v === "string") {
    const t = v.trim();
    const m = /^#?(\d{1,9})$/.exec(t);
    if (m) return { seq: Number(m[1]) };
    if (/^[\w-]{1,64}$/.test(t)) return { id: t };
  }
  throw new BookmarkInputError("関係するタスクは、番号(例: 880)か id で送ってください");
}

/**
 * 渡された欄だけを確かめる。足す時は URL が要る。題名が無ければ URL の場所を題名にする。
 * 直す時に題名を空で送った時も、URL の場所に戻す(題名の無い行を作らない)
 */
export function cleanBookmarkInput(raw: unknown, adding: boolean): BookmarkInput {
  if (!raw || typeof raw !== "object") throw new BookmarkInputError("中身が読めません");
  const r = raw as Record<string, unknown>;
  const out: BookmarkInput = {};
  if (adding || r.url !== undefined) out.url = cleanUrl(r.url);
  if (adding || r.title !== undefined) {
    const t = text("title", r.title);
    if (t !== null) out.title = t;
    else if (out.url) out.title = hostOf(out.url);
    else out.title = "";
  }
  if (r.note !== undefined) out.note = text("note", r.note);
  if (r.openWhen !== undefined) out.openWhen = text("openWhen", r.openWhen);
  if (r.state !== undefined) out.state = text("state", r.state);
  if (r.shelf !== undefined) out.shelf = text("shelf", r.shelf);
  if (r.menu !== undefined) out.menu = text("menu", r.menu);
  if (r.phase !== undefined) out.phase = cleanPhase(r.phase);
  if (r.entrance !== undefined) {
    if (typeof r.entrance !== "boolean") throw new BookmarkInputError("棚の入口は true か false で送ってください");
    out.entrance = r.entrance;
  }
  if (r.pageUpdatedOn !== undefined) out.pageUpdatedOn = cleanDay(r.pageUpdatedOn);
  if (r.task !== undefined) out.task = cleanTaskRef(r.task);
  return out;
}
