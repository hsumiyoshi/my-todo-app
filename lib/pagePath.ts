/**
 * 画面の行き来の記録(#359)に残す「画面の道」。タスクの番号とタグの名前は伏せ、道の形だけを残す。
 * 端末とサーバーの両方で使う(サーバーは端末から来た値を信じず、もう一度通す)。
 * DB を読む物は import しない(端末の部品からも読むため)
 */

/** 決まった道の画面。/login はログインの前なので記録に出ない */
const FIXED_PAGES = ["/", "/ai", "/ai/changes", "/bookmarks", "/capture", "/clone", "/deps", "/favors", "/frames", "/gantt", "/glossary", "/items", "/lifelog", "/lifeplan", "/okaeshi", "/process", "/reference", "/review", "/security", "/start", "/stats", "/suggest", "/tasks", "/themes", "/timeline", "/trade", "/voice", "/weekly"];
/** ステータス別リスト(lib/schema.ts の TASK_STATUSES と同じ。tests/pageLog359.test.ts で比べる) */
export const STATUS_PAGES = ["inbox", "backlog", "todo", "doing", "done", "waiting", "waiting_ext", "archived"];
/** 道の後ろに残してよい引数。画面の中のどこにいるかだけを表す物に限る */
const KEEP_QUERY: Record<string, { key: string; re: RegExp }> = {
  "/weekly": { key: "step", re: /^\d$/ },
  "/start": { key: "step", re: /^\d$/ },
  "/timeline": { key: "mode", re: /^(day|week|month)$/ },
};
/** 知らない道はまとめてこの名前にする(打ち間違いの道などを、そのまま残さない) */
export const OTHER_PAGE = "/other";

/** 記録に出てくる画面の一覧。使われていない画面を見つけるために使う */
export const KNOWN_PAGES = [...FIXED_PAGES, ...STATUS_PAGES.map((s) => `/${s}`), "/tasks/:id", "/tags/:tag", "/items/:id", "/paths/:id", "/themes/:id", "/work/:id"];

/** URL(または道)を、記録に残す画面の道にする */
export function pagePath(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw, "http://local");
  } catch {
    return OTHER_PAGE;
  }
  const p = u.pathname.replace(/\/+$/, "") || "/";
  if (/^\/tasks\/[^/]+$/.test(p)) return "/tasks/:id";
  if (/^\/tags\/[^/]+$/.test(p)) return "/tags/:tag";
  if (/^\/items\/\d+$/.test(p)) return "/items/:id";
  if (/^\/paths\/\d+$/.test(p)) return "/paths/:id";
  // テーマの名前と、作業の画面のタスクの番号も伏せる(#906 の A6。前は記録に出なかった)
  if (/^\/themes\/[^/]+$/.test(p)) return "/themes/:id";
  if (/^\/work\/[^/]+$/.test(p)) return "/work/:id";
  if (STATUS_PAGES.includes(p.slice(1))) return p;
  if (!FIXED_PAGES.includes(p)) return OTHER_PAGE;
  const q = KEEP_QUERY[p];
  const v = q ? u.searchParams.get(q.key) : null;
  return q && v && q.re.test(v) ? `${p}?${q.key}=${v}` : p;
}

/** 記録の道から、引数を外した画面の道(/weekly?step=2 → /weekly) */
export const pageOf = (path: string) => path.split("?")[0];
