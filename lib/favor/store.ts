/**
 * 頼み事(#1826)の置き場。人間が自分で選んで渡した物(文・写真)と「頼まれた」の印を受け、札にして持つ。
 *
 * - 渡された物は、まず favor_items にそのまま残す。整えるのは後(lib/favor/sort.ts)。整えられなくても、文は消えない
 * - 画面の写し(チャットの画面を撮った物)には、頼み事でない会話も写る。読み終えたら写しを消し、頼み事の文だけを残す
 * - 読めるのは人間の画面だけ。AI の道具(MCP)には出さない
 * - 足りない事の無い頼み事は、そのままタスクにする。元の文と写真はタスクに写し、こちらにも7日残す(その間は、押せば戻せる)。
 *   「いらない」を押した物は、元の文ごと消す
 */
import crypto from "node:crypto";
import { sql } from "drizzle-orm";
import { addAttachments, typedImages, type CaptureImage } from "../attachments";
import { favorMonthlyCap, monthStart, spendSince } from "../chat/cost";
import { chatSetting, putChatSetting } from "../chat/settings";
import { hasSecret } from "../clone/chiefRules";
import { getDb } from "../db";
import { nightHold } from "../night";
import { assertRoom } from "../room";
import { safeEqual } from "../auth";
import { STEP_MAX_CHARS, STEPS_MAX } from "../stepRules";
import { addComment, createTask, deleteTask, getTask, getTaskActivity, updateTask, ValidationError, type Task } from "../tasks";
import { dayWord, dayOf, FAVOR_KEEP_DAYS, FAVOR_TEXT_MAX, MARK_WAIT_MIN, MARKS, type Favor, type FavorBox, type FavorIntake, type FavorItem, type IsAsk, type TalkSetting } from "./model";

export * from "./model";

// ---- 送るだけの鍵(iPhone のショートカットに書く) ----

// 設定の置き場(chat_settings)に持つ。バックアップの写しからは、API の鍵と同じく消える
const KEY = "favor_key";
const LAST_OK = "favor_last_ok";
const LAST_REFUSED = "favor_last_refused";

/** 送るだけの鍵。無ければ作る。この鍵では、頼み事を読むことも、ほかの口を使うこともできない */
export function favorKey(): string {
  return chatSetting(KEY) ?? rotateFavorKey();
}
export function rotateFavorKey(): string {
  const key = crypto.randomBytes(24).toString("base64url");
  putChatSetting(KEY, key);
  return key;
}
export function favorKeyMatches(given: unknown): boolean {
  const key = chatSetting(KEY);
  return typeof given === "string" && !!given && !!key && safeEqual(given, key);
}

export const noteFavorOk = (now = new Date()): void => putChatSetting(LAST_OK, now.toISOString());
export const noteFavorRefused = (reason: string, now = new Date()): void => putChatSetting(LAST_REFUSED, JSON.stringify({ at: now.toISOString(), reason: reason.slice(0, 200) }));
export function favorIntake(): FavorIntake {
  const refused = chatSetting(LAST_REFUSED);
  return { lastOk: chatSetting(LAST_OK), lastRefused: refused ? (JSON.parse(refused) as FavorIntake["lastRefused"]) : null };
}

// ---- 会話の中の頼み事(合図) ----

const TALK = "favor_talk";
const TALK_LAST = "favor_talk_last";

/** 会話の中の頼み事を拾うか。初めは切ってある。声を使うので、家族の了解の後に人間が入れる */
export const talkOn = (): boolean => chatSetting(TALK) === "1";
export const setTalk = (on: boolean): void => putChatSetting(TALK, on ? "1" : null);
export const noteTalkEnd = (last: NonNullable<TalkSetting["last"]>): void => putChatSetting(TALK_LAST, JSON.stringify(last));
export function talkSetting(): TalkSetting {
  const last = chatSetting(TALK_LAST);
  return { on: talkOn(), last: last ? (JSON.parse(last) as TalkSetting["last"]) : null };
}

/** 合図を続けて2度受けても、足さない間(ミリ秒) */
const SAME_CUE_MS = 60_000;

/** 「今の会話から拾って」の合図を残す。at は合図の時刻。会話の中身は持たない(読むのは lib/favor/sort.ts)。もう有れば足さない */
export function addCue(at: Date): boolean {
  const db = getDb();
  const [from, to] = [at.getTime() - SAME_CUE_MS, at.getTime() + SAME_CUE_MS].map((ms) => new Date(ms).toISOString());
  if (db.get(sql`SELECT id FROM favor_items WHERE via = 'talk' AND text = '' AND at BETWEEN ${from} AND ${to} LIMIT 1`)) return false;
  db.run(sql`INSERT INTO favor_items (at, text, via) VALUES (${at.toISOString()}, '', 'talk')`);
  return true;
}
/** まだ読んでいない合図(古い順) */
export const cues = (): { id: number; at: string; tries: number }[] => getDb().all(sql`SELECT id, at, tries FROM favor_items WHERE via = 'talk' AND text = '' AND sorted_at IS NULL ORDER BY at, id`);
/** 読み終えた合図。すぐには消さず、同じ合図が遅れて届いた時に足さないために、しばらく持つ */
export const closeCue = (id: number, now: Date): void => void getDb().run(sql`UPDATE favor_items SET sorted_at = ${now.toISOString()} WHERE id = ${id}`);

// ---- 受ける ----

export type Via = "phone" | "page" | "talk";

/** 同じ物をもう一度渡されても、足さない間(ミリ秒)。返事が届かずに押し直した時に、2つ並ばないように */
const SAME_MS = 10 * 60_000;

/**
 * 渡された物を残す。target は、足す先の札(「一言足す」)。screen は、写真が画面の写しの印。戻り値は、新しく残した物の番号(同じ物がもう有れば、空)。
 * 整えられずに文のまま残っている物を、もう一度渡された時は、その札を読み直す(渡し直しが、何も起こさずに終わらないように)
 */
export function addItems(input: { text?: unknown; images?: CaptureImage[]; via: Via; target?: number; screen?: boolean }, now = new Date()): number[] {
  const text = typeof input.text === "string" ? input.text.replace(/\r\n?/g, "\n").trim() : "";
  const images = typedImages(input.images ?? []);
  if (!text && images.length === 0) throw new ValidationError("渡す文か写真がありません");
  if (text.length > FAVOR_TEXT_MAX) throw new ValidationError(`長すぎます(${FAVOR_TEXT_MAX}字まで)`);
  if (input.target !== undefined && !openFavor(input.target)) throw new ValidationError("この頼み事は、もう片付いています");
  if (images.length) assertRoom(images.reduce((n, img) => n + img.data.length, 0));
  const db = getDb();
  const at = now.toISOString();
  const target = input.target ?? null;
  const since = new Date(now.getTime() - SAME_MS).toISOString();
  const had = (body: string, data: Buffer | null): boolean => {
    const same = db.get<{ id: number } | undefined>(sql`SELECT id FROM favor_items WHERE at >= ${since} AND text = ${body} AND data IS ${data} AND target IS ${target} LIMIT 1`);
    if (!same) return false;
    for (const f of db.all<{ id: number }>(sql`SELECT f.id FROM favors f JOIN favor_links l ON l.favor_id = f.id WHERE l.item_id = ${same.id} AND f.state = 'open' AND f.plain IS NOT NULL`)) redoFavor(f.id);
    return true;
  };
  return db.transaction(() => {
    const ids: number[] = [];
    if (text && !had(text, null)) ids.push(db.get<{ id: number }>(sql`INSERT INTO favor_items (at, text, via, target) VALUES (${at}, ${text}, ${input.via}, ${target}) RETURNING id`)!.id);
    for (const img of images) if (!had("", img.data)) ids.push(db.get<{ id: number }>(sql`INSERT INTO favor_items (at, mime, data, via, target, screen) VALUES (${at}, ${img.mime}, ${img.data}, ${input.via}, ${target}, ${input.screen ? 1 : 0}) RETURNING id`)!.id);
    return ids;
  });
}

/** 同じ印をもう一度押されても、足さない間(ミリ秒)。返事が届かずに押し直した時に、2つ並ばないように */
const SAME_MARK_MS = 60_000;

/** 「頼まれた」とだけ残す。中身は、少し後に聞く。夜の0時〜朝7時に当たる時は、朝に聞く */
export function addMark(raw: unknown, now = new Date()): number {
  const mark = typeof raw === "string" ? MARKS.find((m) => m === raw.trim()) : undefined;
  if (!mark) throw new ValidationError(`種類は ${MARKS.join("・")} のどれかです`);
  const due = now.getTime() + MARK_WAIT_MIN * 60_000;
  const at = now.toISOString();
  const remind = new Date(nightHold(due)?.untilMs ?? due).toISOString();
  const again = getDb().get<{ id: number } | undefined>(sql`SELECT id FROM favors WHERE state = 'open' AND mark = ${mark} AND remind_at IS NOT NULL AND created_at > ${new Date(now.getTime() - SAME_MARK_MS).toISOString()} LIMIT 1`);
  if (again) return again.id;
  return getDb().get<{ id: number }>(
    sql`INSERT INTO favors (mark, is_ask, what, remind_at, created_at, updated_at) VALUES (${mark}, 'yes', ${`頼まれた事(${mark})`}, ${remind}, ${at}, ${at}) RETURNING id`
  )!.id;
}

// ---- 読む ----

interface FavorRow {
  id: number;
  state: "open" | "tasked";
  mark: string | null;
  is_ask: IsAsk;
  what: string;
  due: string | null;
  when_text: string;
  lack: string;
  say: string;
  plain: string | null;
  like_task: string | null;
  task_id: string | null;
  remind_at: string | null;
  redo: number;
  tries: number;
  day: string | null;
  part: string;
  why: string;
  steps: string;
  asked_at: string | null;
  made: number;
  held: number;
  created_at: string;
  updated_at: string;
}
export interface RawItem {
  id: number;
  at: string;
  text: string;
  mime: string | null;
  via: Via;
  target: number | null;
  /** Claude に読ませ始めた回数 */
  tries: number;
  /** 画面の写しから来た物 */
  screen: number;
}
/** まだ読んでいない画面の写し。頼み事でない会話も写っているので、読み終えたら消し、タスクにも写さない */
export const isScreen = (i: Pick<RawItem, "mime" | "screen">): boolean => !!i.mime && !!i.screen;

const rowOf = (id: number): FavorRow | null => getDb().get<FavorRow | undefined>(sql`SELECT * FROM favors WHERE id = ${id}`) ?? null;
export const openFavor = (id: number): FavorRow | null => getDb().get<FavorRow | undefined>(sql`SELECT * FROM favors WHERE id = ${id} AND state = 'open'`) ?? null;

export function itemsOf(favorId: number): RawItem[] {
  return getDb().all<RawItem>(sql`SELECT i.id, i.at, i.text, i.mime, i.via, i.target, i.tries, i.screen FROM favor_items i JOIN favor_links l ON l.item_id = i.id WHERE l.favor_id = ${favorId} ORDER BY i.id`);
}
/** 札の物の全部。「一言足す」の直後で、まだ読んでいない物も入れる(片付ける時に、足した文が消えないように) */
const allOf = (id: number): RawItem[] => [...itemsOf(id), ...waitingItems().filter((i) => i.target === id)];
/** 同じ文から出来た、ほかの札の用事(タスクにした物も)。1枚だけを読み直す時に、ほかの札の用事を入れないために渡す */
export const siblingWhats = (id: number): string[] =>
  getDb()
    .all<{ what: string }>(sql`SELECT DISTINCT f.what FROM favors f JOIN favor_links l ON l.favor_id = f.id WHERE f.id <> ${id} AND l.item_id IN (SELECT item_id FROM favor_links WHERE favor_id = ${id})`)
    .map((r) => r.what);
/** Claude に読ませ始めた印。読ませる前に書く */
export function countTry(itemIds: number[], favorId?: number): void {
  const db = getDb();
  for (const id of itemIds) db.run(sql`UPDATE favor_items SET tries = tries + 1 WHERE id = ${id}`);
  if (favorId !== undefined) db.run(sql`UPDATE favors SET tries = tries + 1 WHERE id = ${favorId}`);
}
/** まだ整えていない物(古い順) */
export function waitingItems(): RawItem[] {
  return getDb().all<RawItem>(sql`SELECT id, at, text, mime, via, target, tries, screen FROM favor_items WHERE sorted_at IS NULL AND NOT (via = 'talk' AND text = '') ORDER BY id`);
}
export function itemPhoto(id: number): { mime: string; data: Buffer } | null {
  const r = getDb().get<{ mime: string; data: Uint8Array } | undefined>(sql`SELECT mime, data FROM favor_items WHERE id = ${id} AND data IS NOT NULL`);
  return r ? { mime: r.mime, data: Buffer.from(r.data) } : null;
}

const over = (t: Pick<Task, "status">): boolean => ["done", "archived"].includes(t.status);
const taskRef = (id: string | null): Favor["task"] => {
  const t = id ? getTask(id) : null;
  return t && t.seq !== null ? { id: t.id, seq: t.seq, title: t.title, done: over(t) } : null;
};
function toFavor(r: FavorRow): Favor {
  const like = r.state === "open" ? getTask(r.like_task ?? "") : null;
  const items = itemsOf(r.id);
  // タスクにした後の日は、人間がタスクの画面で動かしていれば、そちらに合わせる
  const day = r.made ? (getTask(r.task_id ?? "")?.scheduledDate ?? null) : r.day;
  const moved = day !== r.day;
  return {
    id: r.id,
    state: r.state,
    mark: r.mark,
    isAsk: r.is_ask,
    what: r.what,
    due: r.due,
    when: r.when_text,
    lack: JSON.parse(r.lack) as string[],
    say: r.say,
    day,
    part: moved ? "" : r.part,
    why: moved ? "" : r.why,
    steps: JSON.parse(r.steps) as string[],
    asked: !!r.asked_at,
    held: !!r.held,
    plain: r.plain,
    secret: items.some((i) => hasSecret(i.text)),
    like: like && !over(like) ? taskRef(like.id) : null,
    task: taskRef(r.task_id),
    made: !!r.made,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    items: items.map((i): FavorItem => ({ id: i.id, at: i.at, text: i.text, photo: !!i.mime, screen: !!i.screen, talk: i.via === "talk" })),
  };
}

/** 開いている札(新しい順)。days を渡すと、その日数の間に動いた物だけ */
export function openFavors(limit = 100, days?: number, now = new Date()): Favor[] {
  const from = days === undefined ? "" : new Date(now.getTime() - days * 86_400_000).toISOString();
  return getDb().all<FavorRow>(sql`SELECT * FROM favors WHERE state = 'open' AND updated_at >= ${from} ORDER BY updated_at DESC, id DESC LIMIT ${limit}`).map(toFavor);
}

/**
 * 続きかを見るために渡す、前の頼み事。まだ開いている物と、そのままタスクにして、まだ終わっていない物。
 * タスクにした物を渡さないと、同じ話の続きを渡された時に、同じタスクがもう1つ出来る
 */
export function recentFavors(limit: number, days: number, now: Date): Favor[] {
  const from = new Date(now.getTime() - days * 86_400_000).toISOString();
  return getDb()
    .all<FavorRow>(sql`SELECT * FROM favors WHERE (state = 'open' OR made = 1) AND updated_at >= ${from} ORDER BY updated_at DESC, id DESC`)
    .map(toFavor)
    .filter((f) => !f.made || (f.task && !f.task.done))
    .slice(0, limit);
}
/** 続きを足せる札か(開いているか、出来たタスクがまだ終わっていない) */
export function alive(id: number): boolean {
  const r = rowOf(id);
  if (!r || r.state === "open") return !!r;
  const task = r.made ? getTask(r.task_id ?? "") : null;
  return !!task && !over(task);
}
/** 決まった番号の札(今の中身) */
export const favorsOf = (ids: number[]): Favor[] => ids.flatMap((id) => rowOf(id) ?? []).map(toFavor);

/** 今月、頼み事を整えるのに使った額。near は、上限の8割を超えた印 */
export function favorSpend(now = new Date()): FavorBox["spend"] {
  const usd = spendSince("favor", monthStart(now).toISOString());
  const cap = favorMonthlyCap();
  return { usd, cap, near: usd >= cap * 0.8 };
}

/** 画面に出す全部。タスクにした物は後ろに並べる */
export function favorBox(now = new Date()): FavorBox {
  const tasked = getDb().all<FavorRow>(sql`SELECT * FROM favors WHERE state = 'tasked' ORDER BY updated_at DESC, id DESC LIMIT 20`).map(toFavor);
  return { favors: [...openFavors(), ...tasked], waiting: waitingItems().length + redoIds().length + cues().length, spend: favorSpend(now) };
}

/** ホームとメニューに出す数。頼み事でなかった物と、タスクから戻した物は数えない */
export function favorCount(): number {
  return getDb().get<{ n: number }>(sql`SELECT count(*) AS n FROM favors WHERE state = 'open' AND is_ask <> 'no' AND held = 0`)!.n;
}

// ---- 札を書く ----

export interface FavorFields {
  isAsk: IsAsk;
  what: string;
  due: string | null;
  when: string;
  lack: string[];
  say: string;
  day: string | null;
  part: string;
  why: string;
  steps: string[];
  plain: string | null;
  likeTask: string | null;
}

export const linkItems = (favorId: number, itemIds: number[]): void => {
  for (const id of itemIds) getDb().run(sql`INSERT OR IGNORE INTO favor_links (favor_id, item_id) VALUES (${favorId}, ${id})`);
};

/** 札を作る。中身の入った札は、もう「中身は?」と聞かない */
export function insertFavor(f: FavorFields, itemIds: number[], now: Date): number {
  const at = now.toISOString();
  const { id } = getDb().get<{ id: number }>(
    sql`INSERT INTO favors (is_ask, what, due, when_text, lack, say, day, part, why, steps, plain, like_task, created_at, updated_at)
      VALUES (${f.isAsk}, ${f.what}, ${f.due}, ${f.when}, ${JSON.stringify(f.lack)}, ${f.say}, ${f.day}, ${f.part}, ${f.why}, ${JSON.stringify(f.steps)}, ${f.plain}, ${f.likeTask}, ${at}, ${at}) RETURNING id`
  )!;
  linkItems(id, itemIds);
  return id;
}
/** 札を書き直し、物をつなぐ。新しい物が来たら、「返事待ち」を外す(まだ足りなければ、また聞く事に並ぶ) */
export function rewriteFavor(id: number, f: FavorFields, itemIds: number[], now: Date): void {
  getDb().run(
    sql`UPDATE favors SET is_ask = ${f.isAsk}, what = ${f.what}, due = ${f.due}, when_text = ${f.when}, lack = ${JSON.stringify(f.lack)}, say = ${f.say},
      day = ${f.day}, part = ${f.part}, why = ${f.why}, steps = ${JSON.stringify(f.steps)}, asked_at = CASE WHEN ${itemIds.length} > 0 THEN NULL ELSE asked_at END,
      plain = ${f.plain}, like_task = ${f.likeTask}, remind_at = NULL, tries = 0, updated_at = ${now.toISOString()} WHERE id = ${id}`
  );
  linkItems(id, itemIds);
}
/** 物をつなぐだけ(整えられなかった時に、足した文を失わない) */
export function appendRaw(id: number, itemIds: number[], plain: string, now: Date): void {
  getDb().run(sql`UPDATE favors SET plain = ${plain}, remind_at = NULL, tries = 0, updated_at = ${now.toISOString()} WHERE id = ${id}`);
  linkItems(id, itemIds);
}
export function markSorted(itemIds: number[], now: Date): void {
  for (const id of itemIds) getDb().run(sql`UPDATE favor_items SET sorted_at = ${now.toISOString()} WHERE id = ${id}`);
}

/** 画面の写しか会話から書き写した、頼み事の文を札に残す。同じ文がもう有れば足さない(同じ所を2度撮った時) */
export function keepQuote(favorId: number, quote: string, at: string, from: "screen" | "talk", now: Date): void {
  if (itemsOf(favorId).some((i) => i.text === quote)) return;
  const via: Via = from === "talk" ? "talk" : "phone";
  linkItems(favorId, [getDb().get<{ id: number }>(sql`INSERT INTO favor_items (at, text, via, sorted_at, screen) VALUES (${at}, ${quote}, ${via}, ${now.toISOString()}, ${from === "screen" ? 1 : 0}) RETURNING id`)!.id]);
}
/** 読み終えた画面の写しを消す */
export function dropScreens(items: RawItem[]): void {
  for (const i of items.filter(isScreen)) {
    getDb().run(sql`DELETE FROM favor_links WHERE item_id = ${i.id}`);
    getDb().run(sql`DELETE FROM favor_items WHERE id = ${i.id}`);
  }
}
/**
 * 読めずに残した画面の写しだけの札を、渡された時の形に戻す(戻したら true)。
 * 1枚に頼み事がいくつも写っている事があるので、1枚の札としては読み直さない。人間が画面で押した物なので、通知はしない
 */
export function requeueScreens(id: number): boolean {
  const items = itemsOf(id);
  if (!items.length || !items.every(isScreen) || mustOpen(id).mark) return false;
  getDb().transaction(() => {
    const db = getDb();
    for (const i of items) db.run(sql`UPDATE favor_items SET sorted_at = NULL, target = NULL, tries = 0, via = 'page' WHERE id = ${i.id}`);
    db.run(sql`DELETE FROM favors WHERE id = ${id}`);
    db.run(sql`DELETE FROM favor_links WHERE favor_id = ${id}`);
  });
  return true;
}

/** 足す先の札が片付いていた物を、足す先の無い物に戻す(次の回で、ふつうに読む) */
export function freeItems(favorId: number): void {
  getDb().run(sql`UPDATE favor_items SET target = NULL WHERE target = ${favorId} AND sorted_at IS NULL`);
}

/** どの札にもつながっていない、整え終えた物を消す。前からあるタスクに足した札のつながりは、数えない(もう戻せないので、元の文が要らない) */
function dropLoose(): void {
  const db = getDb();
  db.run(sql`DELETE FROM favor_items WHERE sorted_at IS NOT NULL AND NOT (via = 'talk' AND text = '') AND id NOT IN (SELECT l.item_id FROM favor_links l JOIN favors f ON f.id = l.favor_id WHERE f.state = 'open' OR f.made = 1)`);
  db.run(sql`DELETE FROM favor_links WHERE item_id NOT IN (SELECT id FROM favor_items)`);
}
function mustOpen(id: number): FavorRow {
  const r = openFavor(id);
  if (!r) throw new ValidationError("この頼み事は、もう片付いています");
  return r;
}

/** いらない。札と、元の文・写真を消す(ほかの札からもつながる物は残す) */
export function dropFavor(id: number): void {
  mustOpen(id);
  const db = getDb();
  db.transaction(() => {
    db.run(sql`DELETE FROM favors WHERE id = ${id}`);
    db.run(sql`DELETE FROM favor_links WHERE favor_id = ${id}`);
    db.run(sql`DELETE FROM favor_items WHERE target = ${id} AND sorted_at IS NULL`);
    dropLoose();
  });
}

/** 別の頼み事にする: 1つの物を札から外し、その物だけの札を作る。両方を、次の回で整え直す */
export function splitFavor(id: number, itemId: number, now = new Date()): void {
  mustOpen(id);
  const items = itemsOf(id);
  if (items.length < 2 || !items.some((i) => i.id === itemId)) throw new ValidationError("分けられる物がありません");
  const db = getDb();
  db.transaction(() => {
    db.run(sql`DELETE FROM favor_links WHERE favor_id = ${id} AND item_id = ${itemId}`);
    const alone = insertFavor(rawFields(items.filter((i) => i.id === itemId), null), [itemId], now);
    // 元の札の題名には、外した物の用事が入っている。読み直すまでは、残った文を題名にする
    db.run(sql`UPDATE favors SET what = ${rawFields(items.filter((i) => i.id !== itemId), null).what} WHERE id = ${id}`);
    redoFavor(alone);
    redoFavor(id);
  });
}

/** ほかの頼み事とまとめる: 物を into に移し、元の札は消す */
export function mergeFavor(id: number, into: number): void {
  const from = mustOpen(id);
  const to = mustOpen(into);
  if (id === into) throw new ValidationError("同じ頼み事です");
  const db = getDb();
  db.transaction(() => {
    const moved = itemsOf(id).map((i) => i.id);
    // 読み直すまでの題名にも、両方の用事を入れる(読み直せなかった時に、片方が見えなくならないように)
    if (moved.length && itemsOf(into).length && from.what !== to.what) db.run(sql`UPDATE favors SET what = ${`${to.what}、${from.what}`} WHERE id = ${into}`);
    linkItems(into, moved);
    // まだ読んでいない物も、移した先に足す
    db.run(sql`UPDATE favor_items SET target = ${into} WHERE target = ${id} AND sorted_at IS NULL`);
    if (from.mark && !to.mark) db.run(sql`UPDATE favors SET mark = ${from.mark} WHERE id = ${into}`);
    db.run(sql`DELETE FROM favors WHERE id = ${id}`);
    db.run(sql`DELETE FROM favor_links WHERE favor_id = ${id}`);
    redoFavor(into);
  });
}

/** 整え直す。中身のある札に、次の回で読み直す印を付ける */
export function redoFavor(id: number): void {
  mustOpen(id);
  if (itemsOf(id).length === 0) return;
  getDb().run(sql`UPDATE favors SET redo = redo + 1 WHERE id = ${id}`);
}
export const redoIds = (): number[] => getDb().all<{ id: number }>(sql`SELECT id FROM favors WHERE state = 'open' AND redo > 0 ORDER BY id`).map((r) => r.id);
/** 読み直した印を外す。読んでいる間にまた頼まれていたら(数が増えていたら)、外さない */
export const clearRedo = (id: number, seen: number): void => void getDb().run(sql`UPDATE favors SET redo = 0 WHERE id = ${id} AND redo = ${seen}`);

/** 整えずに、文のまま札にする時の中身。題名は通知とホームに出るので、秘密らしき物のある文は写さない */
export function rawFields(items: Pick<RawItem, "text" | "screen">[], plain: string | null): FavorFields {
  const first = items.some((i) => hasSecret(i.text)) ? "パスワードか番号らしき物のある頼み事" : (items.map((i) => i.text.split("\n")[0].trim()).find(Boolean) ?? (items.some((i) => i.screen) ? "画面の写しの頼み事" : "写真の頼み事"));
  return { isAsk: "unsure", what: first.length > 60 ? `${first.slice(0, 59)}…` : first, due: null, when: "", lack: [], say: "", day: null, part: "", why: "", steps: [], plain, likeTask: null };
}

/** 聞く文を写した。返事が来るまで「返事待ち」にする */
export function askedFavor(id: number, now = new Date()): void {
  mustOpen(id);
  getDb().run(sql`UPDATE favors SET asked_at = ${now.toISOString()}, updated_at = ${now.toISOString()} WHERE id = ${id}`);
}

// ---- タスクへ ----

const hm = (iso: string) => new Date(iso).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" });
const quote = (text: string) =>
  text
    .split("\n")
    .map((l) => `> ${l}`)
    .join("\n");

/** 元の文を、タスクの説明やコメントに写す形にする */
function origin(items: RawItem[]): string {
  const texts = items.filter((i) => i.text).map((i) => quote(i.text));
  const photos = items.filter((i) => i.mime && !isScreen(i)).length;
  return [
    texts.length ? `元の文:\n${texts.join("\n>\n")}` : "",
    photos ? `元の写真: ${photos}枚(このタスクの写真に入れました)` : "",
    items.some(isScreen) ? "元は、画面の写しです。ほかの会話も写っているので、ここには入れていません" : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}
const photosOf = (items: RawItem[]): CaptureImage[] => items.flatMap((i) => (i.mime && !isScreen(i) ? [{ data: itemPhoto(i.id)!.data }] : []));

/** 片付いた札にする。made は、この札から作ったタスクの印。作った物は、戻せるように元の文を7日残す。前からあるタスクに足した物は、もう写したので消す */
function settle(id: number, taskId: string, made: boolean, now: Date): void {
  const db = getDb();
  const left = allOf(id);
  db.run(sql`UPDATE favors SET state = 'tasked', task_id = ${taskId}, made = ${made ? 1 : 0}, asked_at = NULL, remind_at = NULL, redo = 0, updated_at = ${now.toISOString()} WHERE id = ${id}`);
  // 「一言足す」の直後で、まだ読んでいない文も、札につなぐ
  linkItems(id, left.map((i) => i.id));
  markSorted(left.map((i) => i.id), now);
  dropScreens(left);
  dropLoose();
}

const short = (s: string, n: number) => ([...s].length > n ? `${[...s].slice(0, n - 1).join("")}…` : s);
/** タスクの手順。分からない事が残っていれば、それを聞くのを先にする */
export const stepsOf = (f: { lack: string[]; steps: string[] }): string[] => [...f.lack.map((l) => `${l}を聞く`), ...f.steps].slice(0, STEPS_MAX).map((s) => short(s, STEP_MAX_CHARS));

/** タスクにする。いつやるか・手順・期日・元の文・写真を写す。分からない事が残っていれば、日は決めない */
export function favorToTask(id: number, now = new Date()): Task {
  const f = mustOpen(id);
  const items = allOf(id);
  const lack = JSON.parse(f.lack) as string[];
  // 分からない事が残っている間と、日が過ぎた後は、秘書の選んだ日を使わない
  const day = lack.length || (f.day && f.day < dayOf(now)) ? null : f.day;
  const description = [
    `人から受けた頼み事(${hm(f.created_at)})。「頼み事」の画面で、7日の間は戻せます`,
    day ? `いつやるか: ${dayWord(day, dayOf(now), true)}${f.part ? ` ${f.part}` : ""}${f.why ? `(${f.why})` : ""}` : "",
    f.when_text ? `いつまで: ${f.when_text}` : "",
    lack.length && f.say ? `聞く文(案):\n${quote(f.say)}` : "",
    origin(items),
  ]
    .filter(Boolean)
    .join("\n\n");
  return getDb().transaction(() => {
    const steps = stepsOf({ lack, steps: JSON.parse(f.steps) as string[] });
    const task = createTask({ title: f.what, description, steps, ...(f.due ? { dueDate: f.due } : {}), ...(day ? { status: "todo", scheduledDate: day } : {}) }, "human");
    const photos = photosOf(items);
    if (photos.length) addAttachments(task.id, photos, "human");
    getDb().run(sql`UPDATE favors SET day = ${day} WHERE id = ${id}`);
    settle(id, task.id, true, now);
    return task;
  });
}

/**
 * 足りない事の無い頼み事は、人間が押さなくてもタスクにする。したら true。
 * しない物: 頼み事かはっきりしない・分からない事がある・文のまま残した・同じ用事のタスクがもう有る(足すかどうかを人間が選ぶ)・人間が一度戻した
 */
export function autoTask(id: number, now: Date): boolean {
  const f = favorsOf([id])[0];
  if (!f || f.state !== "open" || f.isAsk !== "yes" || !f.items.length || f.lack.length || f.plain || f.secret || f.like || f.held) return false;
  favorToTask(id, now);
  return true;
}

const FOLLOW = "頼み事の続き(";

/**
 * タスクにした頼み事に、続きが来た。新しい文をタスクのコメントに足し、題名・期日・やる日を直す。
 * 人間がタスクの画面で直した欄は、変えない。戻り値は、何か新しい事があったか(同じ所をもう一度撮っただけなら false)
 */
export function followTask(id: number, f: FavorFields, add: () => void, now: Date): boolean {
  const old = rowOf(id)!;
  const task = getTask(old.task_id ?? "")!;
  const had = new Set(itemsOf(id).map((i) => i.id));
  const db = getDb();
  // 書いていない欄は、前の中身を残す(続きの1通には、変わった事だけが書いてある)
  const next: FavorFields = { ...f, due: f.due ?? old.due, when: f.when || old.when_text, day: f.day ?? old.day, ...(f.day ? {} : { part: old.part, why: old.why }), steps: f.steps.length ? f.steps : (JSON.parse(old.steps) as string[]), likeTask: null };
  const off = f.isAsk !== "yes";
  if (off) next.plain = "取り消しか、変わった事があるようです。元の文を見て、要らなければ「戻す」を押してください";
  else if (f.lack.length) next.plain = `続きで、聞く事が出来ました: ${f.lack.join("、")}`;
  add();
  // 画面の写しそのものは数えない(この後に消す。新しいかは、書き写した文で見る)
  const fresh = itemsOf(id).filter((i) => !had.has(i.id) && !isScreen(i));
  if (!fresh.length) return false;
  const photos = photosOf(fresh);
  if (photos.length) addAttachments(task.id, photos, "human");
  addComment(task.id, `${FOLLOW}${hm(now.toISOString())})\n\n${origin(fresh)}`, "human");
  // 取り消しらしい時は、題名も日も変えず、人間が決める
  if (off) {
    db.run(sql`UPDATE favors SET plain = ${next.plain}, updated_at = ${now.toISOString()} WHERE id = ${id}`);
    return true;
  }
  const patch = {
    ...(task.title === old.what && next.what !== old.what ? { title: next.what } : {}),
    ...(task.dueDate === old.due && next.due !== old.due ? { dueDate: next.due ?? "" } : {}),
    ...(task.scheduledDate === old.day && next.day !== old.day ? { scheduledDate: next.day ?? "", ...(task.status === "inbox" ? { status: "todo" as const } : {}) } : {}),
  };
  if (Object.keys(patch).length) updateTask(task.id, patch, "human");
  rewriteFavor(id, next, [], now);
  return true;
}

function mustMade(id: number): { row: FavorRow; task: Task | null } {
  const row = rowOf(id);
  if (!row || !row.made) throw new ValidationError("この頼み事から作ったタスクは、もう有りません");
  const task = getTask(row.task_id ?? "");
  if (task && over(task)) throw new ValidationError("このタスクは、もう終わっています");
  return { row, task };
}

/** 戻す: 作ったタスクを消し、頼み事に戻す。戻した物は、もう自分からはタスクにしない。人間かAIが書き足したタスクは、消さずに断る */
export function undoTask(id: number, now = new Date()): void {
  const { task } = mustMade(id);
  if (task) {
    if (task.status === "doing") throw new ValidationError("このタスクは、もう始めています。消す時は、タスクの画面で消してください");
    const wrote = getTaskActivity(task.id).some((a) => a.action === "comment" && !String((JSON.parse(a.detail ?? "{}") as { text?: string }).text ?? "").startsWith(FOLLOW));
    if (wrote) throw new ValidationError("このタスクには、もう書き込みがあります。消す時は、タスクの画面で消してください");
  }
  const db = getDb();
  db.transaction(() => {
    if (task) deleteTask(task.id, "human");
    db.run(sql`UPDATE favors SET state = 'open', task_id = NULL, made = 0, held = 1, updated_at = ${now.toISOString()} WHERE id = ${id}`);
  });
}

/** 日を変える。null は、日を決めない(Inbox に置く) */
export function moveDay(id: number, day: string | null, now = new Date()): void {
  const { task } = mustMade(id);
  if (!task) throw new ValidationError("このタスクは、もう有りません");
  if (day !== null && day < dayOf(now)) throw new ValidationError("過ぎた日は選べません");
  const place = ["inbox", "backlog", "todo"].includes(task.status) ? { status: day ? ("todo" as const) : ("inbox" as const) } : {};
  getDb().transaction(() => {
    updateTask(task.id, { scheduledDate: day ?? "", ...place }, "human");
    getDb().run(sql`UPDATE favors SET day = ${day}, part = '', why = '', updated_at = ${now.toISOString()} WHERE id = ${id}`);
  });
}

/** 似たタスクに足す(前の頼み事の続きだった時)。元の文と写真を、コメントとして写す */
export function favorToLikeTask(id: number, now = new Date()): Task {
  const f = mustOpen(id);
  const like = f.like_task ? getTask(f.like_task) : null;
  if (!like || ["done", "archived"].includes(like.status)) throw new ValidationError("足す先のタスクが、もう開いていません");
  const items = allOf(id);
  return getDb().transaction(() => {
    const photos = photosOf(items);
    if (photos.length) addAttachments(like.id, photos, "human");
    addComment(like.id, [`頼み事の続き(${hm(f.created_at)}): ${f.what}`, origin(items)].filter(Boolean).join("\n\n"), "human");
    settle(id, like.id, false, now);
    return like;
  });
}

// ---- 片付け ----

/** タスクにした物・頼み事でなかった物・人間が戻した物を、しばらくしたら消す(毎時の処理から呼ぶ) */
export function purgeFavors(now = new Date()): number {
  const before = new Date(now.getTime() - FAVOR_KEEP_DAYS * 86_400_000).toISOString();
  const db = getDb();
  return db.transaction(() => {
    const ids = db.all<{ id: number }>(sql`SELECT id FROM favors WHERE updated_at < ${before} AND (state = 'tasked' OR is_ask = 'no' OR held = 1)`);
    for (const { id } of ids) {
      db.run(sql`DELETE FROM favors WHERE id = ${id}`);
      db.run(sql`DELETE FROM favor_links WHERE favor_id = ${id}`);
    }
    db.run(sql`DELETE FROM favor_items WHERE via = 'talk' AND text = '' AND sorted_at < ${new Date(now.getTime() - 86_400_000).toISOString()}`);
    dropLoose();
    return ids.length;
  });
}

/** 中身を聞く時刻が来た、印だけの札。聞いた事にして返す */
export function takeDueMarks(now = new Date()): { id: number; mark: string; at: string }[] {
  const db = getDb();
  const due = db.all<{ id: number; mark: string; at: string }>(sql`SELECT id, mark, created_at AS at FROM favors WHERE state = 'open' AND remind_at IS NOT NULL AND remind_at <= ${now.toISOString()} ORDER BY id`);
  for (const d of due) db.run(sql`UPDATE favors SET remind_at = NULL WHERE id = ${d.id}`);
  return due;
}
/** 次に聞く時刻。無ければ null */
export function nextMarkMs(): number | null {
  const at = getDb().get<{ at: string | null }>(sql`SELECT min(remind_at) AS at FROM favors WHERE state = 'open' AND remind_at IS NOT NULL`)?.at;
  return at ? Date.parse(at) : null;
}
