/** 枝の地図の写し(#1923)の読み書き。決まりは sync.ts(ページとの突き合わせ)・edit.ts(声で直す)・read.ts(声で読む)に置く */
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { ValidationError } from "../tasks";
import { bare, type Branch, type Branches, clean, isLive, type MindMap, quote, type Top } from "./model";

interface MapRow {
  id: string;
  rev: number;
  top: string;
  at: number;
}
export interface MapHead {
  id: string;
  rev: number;
  top: Top;
  /** 最後に変わったか、画面で開いた時刻 */
  at: number;
}
const head = (r: MapRow): MapHead => ({ ...r, top: JSON.parse(r.top) as Top });

export const listMaps = (): MapHead[] => getDb().all<MapRow>(sql`SELECT * FROM mind_maps ORDER BY at DESC, id`).map(head);
export const headOf = (id: string): MapHead | null => {
  const r = getDb().get<MapRow>(sql`SELECT * FROM mind_maps WHERE id = ${id}`);
  return r ? head(r) : null;
};
export function loadMap(id: string): MindMap | null {
  const h = headOf(id);
  if (!h) return null;
  const rows = getDb().all<{ id: string; body: string }>(sql`SELECT id, body FROM mind_nodes WHERE map_id = ${id} ORDER BY rowid`);
  return { id, rev: h.rev, top: h.top, nodes: new Map(rows.map((r) => [r.id, JSON.parse(r.body) as Branch])) };
}
export const saveHead = (m: { id: string; rev: number; top: Top }, at: number) =>
  getDb().run(sql`INSERT INTO mind_maps (id, rev, top, at) VALUES (${m.id}, ${m.rev}, ${JSON.stringify(m.top)}, ${at})
    ON CONFLICT(id) DO UPDATE SET rev = excluded.rev, top = excluded.top, at = excluded.at`);
export const saveBranch = (map: string, id: string, b: Branch, r: number) =>
  getDb().run(sql`INSERT INTO mind_nodes (map_id, id, u, r, body) VALUES (${map}, ${id}, ${b.u}, ${r}, ${JSON.stringify(b)})
    ON CONFLICT(map_id, id) DO UPDATE SET u = excluded.u, r = excluded.r, body = excluded.body`);

/** my-todo の側で変えた枝を書く。書いた時刻と、字を変えた時刻を付ける。まん中の枝の字は、地図の名前にもなる */
export function writeBranches(m: MindMap, changed: Branches, now: number) {
  for (const [id, b] of changed) {
    const was = m.nodes.get(id);
    const u = Math.max(now, (was?.u ?? 0) + 1);
    const next: Branch = { ...b, u, ut: was && was.t === b.t ? (was.ut ?? 0) : u };
    m.nodes.set(id, next);
    saveBranch(m.id, id, next, ++m.rev);
  }
  const root = m.nodes.get(m.top.root);
  if (isLive(root) && root.t) m.top = { ...m.top, name: clean(root.t) };
  saveHead(m, now);
}

// ---------------------------------------------------------------- 小さな控え(確かめの印・声で最後に直した地図)

const metaKey = (k: "ask" | "last") => `mind.${k}`;
export const getNote = (k: "ask" | "last"): string | null => getDb().get<{ value: string }>(sql`SELECT value FROM meta WHERE key = ${metaKey(k)}`)?.value ?? null;
export const setNote = (k: "ask" | "last", value: string) =>
  getDb().run(sql`INSERT INTO meta (key, value) VALUES (${metaKey(k)}, ${value}) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);

// ---------------------------------------------------------------- 画面でいま開いている地図

/** 覚えておく端末の数。使わなくなった端末を残し続けない */
const DEVS = 30;

/**
 * 端末が開いている地図と、選んでいる枝。前と変わった時だけ書く。
 * 机に開いたままのパソコンは、同じ値を送り続ける。その分で、手元のスマホの地図を押しのけない
 */
export function noteDevice(dev: string, cur: string | null, sel: number | null, now: number) {
  const db = getDb();
  const was = db.get<{ cur: string | null; sel: number | null }>(sql`SELECT cur, sel FROM mind_devs WHERE dev = ${dev}`);
  if (was && was.cur === cur && was.sel === sel) return;
  const last = db.get<{ at: number | null }>(sql`SELECT max(at) AS at FROM mind_devs`)?.at ?? 0;
  db.run(sql`INSERT INTO mind_devs (dev, cur, sel, at) VALUES (${dev}, ${cur}, ${sel}, ${Math.max(now, last + 1)})
    ON CONFLICT(dev) DO UPDATE SET cur = excluded.cur, sel = excluded.sel, at = excluded.at`);
  db.run(sql`DELETE FROM mind_devs WHERE dev NOT IN (SELECT dev FROM mind_devs ORDER BY at DESC LIMIT ${DEVS})`);
  if (cur && cur !== was?.cur) db.run(sql`UPDATE mind_maps SET at = ${now} WHERE id = ${cur}`);
}
/** いま画面で開いている地図と、選んでいる枝の番号 */
export const onScreen = (): { cur: string | null; sel: number | null } => getDb().get<{ cur: string | null; sel: number | null }>(sql`SELECT cur, sel FROM mind_devs ORDER BY at DESC LIMIT 1`) ?? { cur: null, sel: null };

// ---------------------------------------------------------------- どの地図か

export const NO_MAPS = "枝の地図が、まだ届いていません。地図のページで、地図の名前を押し、「声の会話とつなぐ」を押すと入ります";
const choices = (l: MapHead[]) => l.slice(0, 10).map((m) => `${quote(m.top.name)}(id: ${m.id})`).join("、");

/** 名前の一部か id から、地図を1枚に決める。無ければ、画面でいま開いている地図。決まらない時は、候補を返して断る */
export function resolveMap(raw: string | undefined): MapHead {
  const open = listMaps().filter((m) => !m.top.gone);
  const want = raw?.trim();
  if (want) {
    const exact = headOf(want);
    if (exact?.top.gone) throw new ValidationError(`${quote(exact.top.name)}は、しまってある地図です。ページで出すと、使えます`);
    if (exact) return exact;
    const hits = open.filter((m) => bare(m.top.name).includes(bare(want)));
    const same = hits.filter((m) => bare(m.top.name) === bare(want));
    const hit = same.length === 1 ? same : hits;
    if (hit.length === 1) return hit[0];
    if (hit.length) throw new ValidationError(`「${want}」に当たる地図が${hit.length}枚有ります: ${choices(hit)}。どれかを聞いてください`);
  }
  if (!open.length) throw new ValidationError(NO_MAPS);
  if (want) throw new ValidationError(`「${want}」という地図は有りません。有るのは、${choices(open)}です`);
  const { cur } = onScreen();
  const now = open.find((m) => m.id === cur) ?? (open.length === 1 ? open[0] : null);
  if (!now) throw new ValidationError(`画面で開いている地図が分かりません。どの地図かを聞いてください: ${choices(open)}`);
  return now;
}
