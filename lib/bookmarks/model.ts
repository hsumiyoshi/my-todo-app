/**
 * ブックマーク(#518)の形と、送られた欄の確かめ方。画面でも使うので、台帳を読まないこのファイルに置く(読み書きは store.ts)
 */

export interface Bookmark {
  id: number;
  title: string;
  url: string;
  /** 一言の説明 */
  note: string | null;
  createdAt: string;
  /** 足した人(human か ai:<名前>) */
  createdBy: string;
  updatedAt: string;
  updatedBy: string;
}

/** 文の長さの上限 */
export const LIMITS = { title: 100, url: 2000, note: 300 } as const;

export class BookmarkInputError extends Error {}

export interface BookmarkInput {
  title?: string;
  url?: string;
  note?: string | null;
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

function text(field: "title" | "note", v: unknown): string | null {
  if (v === undefined || v === null || (typeof v === "string" && v.trim() === "")) return null;
  if (typeof v !== "string") throw new BookmarkInputError(`${field === "title" ? "題名" : "説明"}は文字で送ってください`);
  const t = v.trim();
  if (t.length > LIMITS[field]) throw new BookmarkInputError(`${field === "title" ? "題名" : "説明"}は${LIMITS[field]}字までです`);
  return t;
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
  return out;
}
