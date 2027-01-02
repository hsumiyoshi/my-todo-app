/**
 * 枝から開ける先の名前(#1932)。スマホの地図では、リンクが矢印だけで、何が付いているか分からなかった。
 *
 * - タスクは、枝の字の中の番号(「現場 #12」)で付く。地図のページと同じ形にする。住所で付いた物も、タスクと見分ける
 * - ほかのページの名前は、my-todo の中から探す。外へは読みに行かない
 */
import { inArray, sql } from "drizzle-orm";
import { listBookmarks } from "../bookmarks/store";
import { type BriefRow, briefRow } from "../briefList";
import { getDb } from "../db";
import { parseLink } from "../linkLabel";
import { tasks } from "../schema";
import { getTask } from "../tasks";
import { type Branch, clean, quote, word } from "./model";

// ---------------------------------------------------------------- 字の中の番号

/** ページと同じ読み方。全角の「＃１２」も読む。「issue #12」は、タスクと見ない */
const TAG = /(^|[^\w/&#＃])[#＃]([0-9０-９]{1,5})(?![\w０-９])/g;
const isIssue = (t: string, i: number) => /issue\s*$/i.test(t.slice(0, i + 1));
const num = (s: string) => Number(s.normalize("NFKC"));

/** 字の中の番号(重ねずに、出た順) */
export const tagsOf = (t: string): number[] => [...new Set([...t.matchAll(TAG)].filter((m) => !isIssue(t, m.index)).map((m) => num(m[2])))].filter(Boolean);
/** 字から、その番号だけを抜く */
export const untag = (t: string, seqs: readonly number[]): string => clean(t.replace(TAG, (all, head: string, n: string, i: number) => (seqs.includes(num(n)) && !isIssue(t, i) ? head : all)), Infinity);

// ---------------------------------------------------------------- タスク

export interface TaskName {
  id: string;
  seq: number;
  title: string;
}
const COLS = { id: tasks.id, seq: tasks.seq, title: tasks.title };

/** 番号から題名。無い番号は入らない */
export function taskNames(seqs: readonly number[]): Map<number, TaskName> {
  if (!seqs.length) return new Map();
  const rows = getDb().select(COLS).from(tasks).where(inArray(tasks.seq, [...seqs])).all();
  return new Map(rows.map((r) => [r.seq!, r as TaskName]));
}
/** 字に付いているタスク */
export const tasksIn = (t: string): TaskName[] => {
  const seqs = tagsOf(t);
  const names = taskNames(seqs);
  return seqs.flatMap((n) => names.get(n) ?? []);
};

/** 声で言う時の、枝の字。付いたタスクの番号は抜く(番号は読み上げない)。番号だけの枝は、題名にする */
export function spoken(b: Branch): string {
  const on = tasksIn(b.t);
  return on.length ? untag(b.t, on.map((k) => k.seq)) || on[0].title : word(b);
}

/** 住所の中のタスクの id。タスクの画面(/tasks/…)と、AI の画面から開く形(/ai?task=…) */
function taskIdIn(url: string): string | null {
  if (!URL.canParse(url)) return null;
  const u = new URL(url);
  return /^\/tasks\/([\w-]{6,80})\/?$/.exec(u.pathname)?.[1] ?? (u.pathname === "/ai" ? u.searchParams.get("task") : null);
}
/** 住所から、付いているタスク。id は世界で1つなので、どこの my-todo の住所かは見ない */
function taskAt(url: string): TaskName | null {
  const id = taskIdIn(url);
  const r = id ? getDb().select(COLS).from(tasks).where(inArray(tasks.id, [id])).get() : undefined;
  return r?.seq ? (r as TaskName) : null;
}
/** 声の会話の AI が書いた「#12」か住所から、タスク。タスクでない住所は null、番号の形なのに無い時は undefined */
export function taskFrom(raw: string): TaskName | null | undefined {
  const n = /^[#＃]?\s*([0-9０-９]{1,5})$/.exec(raw.trim())?.[1];
  return n ? taskNames([num(n)]).get(num(n)) : taskAt(raw.trim());
}

// ---------------------------------------------------------------- ほかのページ

/** 比べる時の住所。ページの中の場所(#…)と、終わりの / の違いを消す */
const keyOf = (url: string): string => (URL.canParse(url) ? new URL(url).href.replace(/#.*$/, "").replace(/\/$/, "") : url);
/** 名前になるか。指す言葉と、住所そのものは、名前にしない */
const isName = (t: string) => !!t && !/^(ここ|こちら|これ|リンク|開く|詳細|https?:.*)$/i.test(t);
const LINK = /\[([^\]\n]{1,200})\]\((https:\/\/[^\s)]+)\)/g;
/** 1回に読むコメントの数。新しい方から読み、名前が全部そろったら止める(+action は、並べ替えの要る索引を使わせない印) */
const PAGE = 500;

/**
 * 住所からページの名前。ブックマークの題名 → タスクの資料と説明 → コメント(新しい順)の「[名前](住所)」の順に探す。
 * 見つからない住所は入らない
 */
export function pageNames(urls: readonly string[]): Map<string, string> {
  const found = new Map<string, string>();
  const left = new Set(urls.map(keyOf));
  const take = (url: string, name: string) => {
    const key = keyOf(url);
    const t = clean(name, 200);
    if (left.has(key) && isName(t)) {
      found.set(key, t);
      left.delete(key);
    }
  };
  const read = (text: unknown) => {
    if (typeof text === "string") for (const m of text.matchAll(LINK)) take(m[2], m[1]);
  };

  if (left.size) for (const b of listBookmarks()) take(b.url, b.title);
  if (left.size) {
    const rows = getDb().all<{ links: string | null; text: string | null }>(sql`SELECT links, description AS text FROM tasks
      WHERE instr(links, '](https://') > 0 OR instr(description, '](https://') > 0 ORDER BY seq DESC`);
    for (const r of rows) {
      for (const line of JSON.parse(r.links || "[]") as string[]) {
        const { label, target } = parseLink(line);
        if (label) take(target, label);
      }
      read(r.text);
    }
  }
  for (let before = Number.MAX_SAFE_INTEGER; left.size; ) {
    const rows = getDb().all<{ id: number; detail: string }>(sql`SELECT id, detail FROM activity_log
      WHERE +action = 'comment' AND id < ${before} AND instr(detail, '](https://') > 0 AND json_valid(detail) ORDER BY id DESC LIMIT ${PAGE}`);
    for (const r of rows) Object.values(JSON.parse(r.detail) as object).forEach(read);
    if (rows.length < PAGE) break;
    before = rows.at(-1)!.id;
  }
  return new Map(urls.flatMap((u) => (found.has(keyOf(u)) ? [[u, found.get(keyOf(u))!]] : [])));
}

// ---------------------------------------------------------------- 地図のページへの答え・声で読む時の形

/** ページが名前を訊ける数。1回の突き合わせにつき */
export const ASK_NAMES = 20;
/** タスクなら、短い一覧と同じ形(ページが状態の言葉に直す)。ほかのページなら名前。分からなければ null */
export type Place = { task: BriefRow & { id: string } } | { name: string } | null;

export function placesOf(urls: readonly string[]): Record<string, Place> {
  const list = [...new Set(urls)].slice(0, ASK_NAMES).map((url) => ({ url, task: taskAt(url) }));
  const names = pageNames(list.filter((p) => !p.task).map((p) => p.url));
  return Object.fromEntries(
    list.map(({ url, task }) => {
      if (task) return [url, { task: { ...briefRow(getTask(task.id)!), id: task.id } }];
      const name = names.get(url);
      return [url, name ? { name } : null];
    })
  );
}

const SHOW = 40;
const hostOf = (url: string) => (URL.canParse(url) ? new URL(url).hostname.replace(/^www\./, "") : "");
/** 声で読む時に、枝の字の後ろに足す「何が付いているか」。枝ごとに返す */
export function attached(branches: readonly Branch[]): Map<Branch, string> {
  const names = taskNames([...new Set(branches.flatMap((b) => tagsOf(b.t)))]);
  const links = new Map([...new Set(branches.flatMap((b) => b.ln || []))].map((u) => [u, taskAt(u)]));
  const pages = pageNames(branches.flatMap((b) => (b.ln && !b.lt && !links.get(b.ln) ? [b.ln] : [])));
  return new Map(
    branches.map((b) => {
      const at = b.ln ? links.get(b.ln) : null;
      const titles = [...new Set([...tagsOf(b.t), ...(at ? [at.seq] : [])])].flatMap((n) => (at?.seq === n ? at : names.get(n))?.title ?? []);
      const page = b.ln && !at ? b.lt || pages.get(b.ln) : "";
      const link = b.ln && !at ? `（リンク${page ? quote(page, SHOW) : ` ${hostOf(b.ln)}`}）` : "";
      return [b, titles.map((t) => `（タスク${quote(t, SHOW)}）`).join("") + link];
    })
  );
}
