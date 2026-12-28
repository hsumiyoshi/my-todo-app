/**
 * クローン(#1261)の段1の置き場。クローンが出した「やりたい事」の案・クローン自身の決まり・動いた記録。
 *
 * - クローンが書くのは、ここの3つの表(clone_wants・clone_notes・clone_runs)と、費用の記録(chat_usage の source = 'clone')だけ。
 *   タスク・コメント・質問には書かない。行を作るのはいつもクローン(created_by = 'clone')で、人間の名前にはしない
 * - 決める・直す・外す・戻す・採るは、人間だけがする(人間の画面の口。app/api/clone)
 * - 人間の直しは、元の形(original_text・original_weight)と並べて残し、次の回のクローンが読む
 */
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { ValidationError } from "../tasks";
import { titleKey } from "../chat/tools";
import { hasMoney, HUMAN_NOTE_TEXT_MAX, HUMAN_SOURCES, isHumanWords, noteMark, NOTE_TEXT_MAX, NOTE_WHY_MAX, type NoteSource } from "./chiefRules";

/** やりたい事の文の長さの上限(字) */
export const WANT_TEXT_MAX = 80;
/** そう思った訳(場所だけ)の長さの上限(字) */
export const WANT_REASON_MAX = 120;
/** 1回に出せる案の数 */
export const WANTS_PER_RUN = 15;
/** 決まりの文と訳の長さの上限(字)。受付の覚える札(#1336)と同じ数なので、lib/clone/chiefRules.ts に置く */
export { NOTE_TEXT_MAX, NOTE_WHY_MAX };
/** 1回のふり返りで出せる決まりの案の数 */
export const NOTES_PER_REVIEW = 3;
/** ふり返りのまとめの長さの上限(字) */
export const SUMMARY_MAX = 600;
/** 毎回読む、採った決まりの数(新しい順) */
export const ADOPTED_NOTES_READ = 20;
/** 毎回読む、あなたの言葉(人間が自分で言った決まり。#1336)の数(新しい順)。クローンの決まりの20件とは別に数える */
export const HUMAN_NOTES_READ = 40;
/** 毎回読む、外したやりたい事の数(新しい順)。画面の「外した物」も同じ数 */
export const DROPPED_READ = 30;
/** 毎回読む、人間の直しの数(新しい順) */
export const EDITS_READ = 20;
/** 動いた記録を画面に出す数 */
export const RUNS_SHOWN = 10;

export const WEIGHTS = ["high", "mid", "low"] as const;
export type Weight = (typeof WEIGHTS)[number];
export const WEIGHT_LABEL: Record<Weight, string> = { high: "高", mid: "中", low: "低" };
export type WantStatus = "proposed" | "decided" | "dropped";
export type NoteStatus = "proposed" | "adopted" | "dropped";
/**
 * drafts は段2の下書き(と、段3の答え)。lib/clone/drafts.ts。asks は秘書長からの質問(#1336)。lib/clone/asks.ts。
 * stall は止まったタスクの朝の報告(#1754)。lib/chief/stallDraft.ts。evening は今夜の順番(#1759)。lib/evening/draft.ts
 */
export type RunKind = "wants" | "review" | "drafts" | "asks" | "stall" | "triage" | "evening";
/** hourly は、下書きの毎時の回。chain は、人間が質問に答えた後に続けて動く質問の回(#1371) */
export type RunTrigger = "weekly" | "button" | "hourly" | "chain";
export type RunStatus = "running" | "ok" | "failed" | "skipped";

export interface Want {
  id: number;
  text: string;
  reason: string;
  weight: Weight;
  status: WantStatus;
  originalText: string;
  originalWeight: Weight;
  edited: boolean;
  /** 決めたやりたい事の言い直しの案なら、元の id。決めると、元を外す */
  replacesId: number | null;
  /** 言い直す元の文(画面に「#id の言い直し」と出すため) */
  replacesText: string | null;
  runId: number | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  decidedAt: string | null;
  droppedAt: string | null;
}

export interface Note {
  id: number;
  text: string;
  why: string;
  status: NoteStatus;
  /** 出どころ(#1336)。clone はクローンの案。chat・answer・judgment は人間が自分で言った事(あなたの言葉) */
  source: NoteSource;
  /** 元の札(chat・judgment)か、秘書長の質問(answer)の番号 */
  sourceId: number | null;
  runId: number | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface CloneRun {
  id: number;
  kind: RunKind;
  trigger: RunTrigger;
  status: RunStatus;
  startedAt: string;
  finishedAt: string | null;
  usd: number;
  summary: string | null;
  error: string | null;
  stats: ReviewStats | null;
  /** 表を見直す回が書いた「今週わかった事」(#1371。1〜3行)。ほかの回は null */
  learned: string[] | null;
  /** 質問の回で、秘書が「今はこれで十分」と言ったか(#1371)。false の時だけ、答えの後に次の質問を続ける。ほかの回は null */
  satisfied: boolean | null;
}

/** 文を1行にそろえる(改行と続く空白を1つの空白にする) */
export const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

export { hasMoney };

const isWeight = (v: unknown): v is Weight => typeof v === "string" && (WEIGHTS as readonly string[]).includes(v);

// ---- やりたい事 ----

type WantRow = {
  id: number;
  text: string;
  reason: string;
  weight: string;
  status: string;
  original_text: string;
  original_weight: string;
  edited: number;
  replaces_id: number | null;
  replaces_text: string | null;
  run_id: number | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  decided_at: string | null;
  dropped_at: string | null;
};
const toWant = (r: WantRow): Want => ({
  id: r.id,
  text: r.text,
  reason: r.reason,
  weight: r.weight as Weight,
  status: r.status as WantStatus,
  originalText: r.original_text,
  originalWeight: r.original_weight as Weight,
  edited: r.edited === 1,
  replacesId: r.replaces_id,
  replacesText: r.replaces_text,
  runId: r.run_id,
  createdBy: r.created_by,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  decidedAt: r.decided_at,
  droppedAt: r.dropped_at,
});
const WANT_COLS = sql.raw(
  "w.id, w.text, w.reason, w.weight, w.status, w.original_text, w.original_weight, w.edited, w.replaces_id, o.text AS replaces_text, w.run_id, w.created_by, w.created_at, w.updated_at, w.decided_at, w.dropped_at"
);

export function getWant(id: number): Want | null {
  const r = getDb().get<WantRow>(sql`SELECT ${WANT_COLS} FROM clone_wants w LEFT JOIN clone_wants o ON o.id = w.replaces_id WHERE w.id = ${id}`);
  return r ? toWant(r) : null;
}

/** 状態ごとの一覧。案は出した順、決めた物は重み・決めた順、外した物は外した新しい順に DROPPED_READ 件 */
export function listWants(status: WantStatus): Want[] {
  const db = getDb();
  const rows =
    status === "proposed"
      ? db.all<WantRow>(sql`SELECT ${WANT_COLS} FROM clone_wants w LEFT JOIN clone_wants o ON o.id = w.replaces_id WHERE w.status = 'proposed' ORDER BY w.id`)
      : status === "decided"
        ? db.all<WantRow>(
            sql`SELECT ${WANT_COLS} FROM clone_wants w LEFT JOIN clone_wants o ON o.id = w.replaces_id WHERE w.status = 'decided'
              ORDER BY CASE w.weight WHEN 'high' THEN 0 WHEN 'mid' THEN 1 ELSE 2 END, w.decided_at, w.id`
          )
        : db.all<WantRow>(
            sql`SELECT ${WANT_COLS} FROM clone_wants w LEFT JOIN clone_wants o ON o.id = w.replaces_id WHERE w.status = 'dropped'
              ORDER BY w.dropped_at DESC, w.id DESC LIMIT ${DROPPED_READ}`
          );
  return rows.map(toWant);
}

/** 人間の直し(クローンの元の形 → 人間が決めた形)。新しい順に EDITS_READ 件 */
export function recentEdits(limit = EDITS_READ, sinceIso?: string): Want[] {
  const since = sinceIso ?? "";
  return getDb()
    .all<WantRow>(
      sql`SELECT ${WANT_COLS} FROM clone_wants w LEFT JOIN clone_wants o ON o.id = w.replaces_id
        WHERE w.edited = 1 AND w.updated_at >= ${since} ORDER BY w.updated_at DESC, w.id DESC LIMIT ${limit}`
    )
    .map(toWant);
}

/** 人間が案のまま外した物(決めた後で外した物は入れない)。新しい順 */
export function recentRejected(sinceIso: string): Want[] {
  return getDb()
    .all<WantRow>(
      sql`SELECT ${WANT_COLS} FROM clone_wants w LEFT JOIN clone_wants o ON o.id = w.replaces_id
        WHERE w.status = 'dropped' AND w.decided_at IS NULL AND w.dropped_at >= ${sinceIso} ORDER BY w.dropped_at DESC, w.id DESC LIMIT ${DROPPED_READ}`
    )
    .map(toWant);
}

/** 比べる形(受付の札の題名と同じ。全角と半角・大文字と小文字・空白と句読点の違いは見ない) */
export const wantKey = (s: string) => titleKey(s.normalize("NFKC")).replace(/[・…]/g, "");

export interface ProposeOutcome<T> {
  added: T[];
  /** 形が決まりと違って外した数(長さ・重み・数の上限・お金の額・言い直す元が無い) */
  invalid: number;
  /** 前からある物と重なって外した数 */
  duplicate: number;
}

/**
 * クローンの案を残す(propose_wants)。形の違う物は外し、前からある物と重なる物も外す(回は止めない)。
 * 重なりを見る先: まだ見ていない案・決めたやりたい事・新しく外した物(DROPPED_READ 件)・同じ回の先の案。
 * 言い直し(replaces_id)は、決めたやりたい事にだけ出せる。同じ元の言い直しが、まだ見ていない案にあれば重なりとする
 */
export function proposeWants(items: unknown[], runId: number | null, now = new Date()): ProposeOutcome<Want> {
  const db = getDb();
  const at = now.toISOString();
  return db.transaction(() => {
    const keys = new Set([...listWants("proposed"), ...listWants("decided"), ...listWants("dropped")].map((w) => wantKey(w.text)));
    const replacing = new Set(
      listWants("proposed")
        .map((w) => w.replacesId)
        .filter((id): id is number => id !== null)
    );
    const out: ProposeOutcome<Want> = { added: [], invalid: 0, duplicate: 0 };
    items.forEach((raw, i) => {
      if (i >= WANTS_PER_RUN || !raw || typeof raw !== "object") {
        out.invalid++;
        return;
      }
      const r = raw as Record<string, unknown>;
      const text = typeof r.text === "string" ? oneLine(r.text) : "";
      const reason = typeof r.reason === "string" ? oneLine(r.reason) : "";
      const rep = r.replaces_id ?? null;
      const okShape =
        text.length >= 1 &&
        text.length <= WANT_TEXT_MAX &&
        reason.length >= 1 &&
        reason.length <= WANT_REASON_MAX &&
        isWeight(r.weight) &&
        !hasMoney(text) &&
        !hasMoney(reason) &&
        (rep === null || (typeof rep === "number" && Number.isInteger(rep) && rep > 0));
      if (!okShape) {
        out.invalid++;
        return;
      }
      const replacesId = rep as number | null;
      if (replacesId !== null && getWant(replacesId)?.status !== "decided") {
        out.invalid++;
        return;
      }
      const key = wantKey(text);
      if (keys.has(key) || (replacesId !== null && replacing.has(replacesId))) {
        out.duplicate++;
        return;
      }
      keys.add(key);
      if (replacesId !== null) replacing.add(replacesId);
      const weight = r.weight as Weight;
      const id = Number(
        db.get<{ id: number }>(sql`INSERT INTO clone_wants (text, reason, weight, status, original_text, original_weight, edited, replaces_id, run_id, created_by, created_at, updated_at)
          VALUES (${text}, ${reason}, ${weight}, 'proposed', ${text}, ${weight}, 0, ${replacesId}, ${runId}, 'clone', ${at}, ${at}) RETURNING id`)!.id
      );
      out.added.push(getWant(id)!);
    });
    return out;
  });
}

/** 人間が決めた・直した・戻した文が、ほかのやりたい事(まだ見ていない案と決めた物)と重ならないか */
function assertNoTwin(text: string, selfId: number, alsoSkip: number | null): void {
  const key = wantKey(text);
  const twin = [...listWants("proposed"), ...listWants("decided")].find((w) => w.id !== selfId && w.id !== alsoSkip && wantKey(w.text) === key);
  if (twin) throw new ValidationError(`同じやりたい事が、もう${twin.status === "decided" ? "決めてあります" : "案にあります"}(「${twin.text}」)`);
}

/** 言い直しの案を決めた時に、元のやりたい事を外す */
function dropReplaced(w: Want, at: string): void {
  if (w.replacesId === null) return;
  getDb().run(sql`UPDATE clone_wants SET status = 'dropped', dropped_at = ${at}, updated_at = ${at} WHERE id = ${w.replacesId} AND status = 'decided'`);
}

export type WantAction = "decide" | "edit" | "drop" | "undrop";

/**
 * 人間がやりたい事を扱う。
 * - decide: 案を決める(決めた物はそのまま)。言い直しの案なら、元を外す
 * - edit: 文か重みを直して決める。クローンの元の形と違えば edited = 1(元に戻せば 0)
 * - drop: 外す(案も決めた物も)。undrop: 戻す(決めた事がある物は決めた物へ、無い物は案へ)
 * 外した物は、戻してから決める・直す
 */
export function actOnWant(id: number, body: { action?: unknown; text?: unknown; weight?: unknown }, now = new Date()): Want {
  const db = getDb();
  const at = now.toISOString();
  return db.transaction(() => {
    const w = getWant(id);
    if (!w) throw new ValidationError("そのやりたい事は見つかりませんでした");
    const action = body.action;
    if (action === "decide") {
      if (w.status === "dropped") throw new ValidationError("外した物です。先に戻してください");
      if (w.status === "decided") return w;
      assertNoTwin(w.text, w.id, w.replacesId);
      db.run(sql`UPDATE clone_wants SET status = 'decided', decided_at = ${at}, updated_at = ${at} WHERE id = ${id}`);
      dropReplaced(w, at);
      return getWant(id)!;
    }
    if (action === "edit") {
      if (w.status === "dropped") throw new ValidationError("外した物です。先に戻してください");
      const text = body.text === undefined ? w.text : typeof body.text === "string" ? oneLine(body.text) : "";
      if (!text) throw new ValidationError("やりたい事を書いてください");
      if (text.length > WANT_TEXT_MAX) throw new ValidationError(`やりたい事は${WANT_TEXT_MAX}字までです`);
      const weight = body.weight === undefined ? w.weight : body.weight;
      if (!isWeight(weight)) throw new ValidationError("重みは high・mid・low のどれかです");
      assertNoTwin(text, w.id, w.replacesId);
      const edited = text !== w.originalText || weight !== w.originalWeight ? 1 : 0;
      db.run(sql`UPDATE clone_wants SET text = ${text}, weight = ${weight}, edited = ${edited}, status = 'decided',
        decided_at = coalesce(decided_at, ${at}), updated_at = ${at} WHERE id = ${id}`);
      if (w.status === "proposed") dropReplaced(w, at);
      return getWant(id)!;
    }
    if (action === "drop") {
      if (w.status === "dropped") return w;
      db.run(sql`UPDATE clone_wants SET status = 'dropped', dropped_at = ${at}, updated_at = ${at} WHERE id = ${id}`);
      return getWant(id)!;
    }
    if (action === "undrop") {
      if (w.status !== "dropped") return w;
      assertNoTwin(w.text, w.id, null);
      const back = w.decidedAt ? "decided" : "proposed";
      db.run(sql`UPDATE clone_wants SET status = ${back}, dropped_at = NULL, updated_at = ${at} WHERE id = ${id}`);
      return getWant(id)!;
    }
    throw new ValidationError("action は decide・edit・drop・undrop のどれかです");
  });
}

// ---- クローン自身の決まり ----

type NoteRow = {
  id: number;
  text: string;
  why: string;
  status: string;
  source: string;
  source_id: number | null;
  run_id: number | null;
  created_by: string;
  created_at: string;
  updated_at: string;
};
const toNote = (r: NoteRow): Note => ({
  id: r.id,
  text: r.text,
  why: r.why,
  status: r.status as NoteStatus,
  source: r.source as NoteSource,
  sourceId: r.source_id,
  runId: r.run_id,
  createdBy: r.created_by,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export function getNote(id: number): Note | null {
  const r = getDb().get<NoteRow>(sql`SELECT * FROM clone_notes WHERE id = ${id}`);
  return r ? toNote(r) : null;
}

/** 案は出した順。採った物は採った新しい順に、上限まで(毎回の回はこの数だけ読む) */
export function listNotes(status: "proposed" | "adopted", limit = ADOPTED_NOTES_READ): Note[] {
  const db = getDb();
  const rows =
    status === "proposed"
      ? db.all<NoteRow>(sql`SELECT * FROM clone_notes WHERE status = 'proposed' ORDER BY id`)
      : db.all<NoteRow>(sql`SELECT * FROM clone_notes WHERE status = 'adopted' ORDER BY updated_at DESC, id DESC LIMIT ${limit}`);
  return rows.map(toNote);
}

/**
 * ふり返りで出した決まりの案を残す(propose_notes)。形の違う物と、案・採った物と同じ文の物は外す。
 * 1回に NOTES_PER_REVIEW 件まで(多い分は形の違う物と数える)
 */
export function proposeNotes(items: unknown[], runId: number | null, now = new Date()): ProposeOutcome<Note> {
  const db = getDb();
  const at = now.toISOString();
  return db.transaction(() => {
    const keys = new Set([...listNotes("proposed"), ...listNotes("adopted", 1000)].map((n) => wantKey(n.text)));
    const out: ProposeOutcome<Note> = { added: [], invalid: 0, duplicate: 0 };
    items.forEach((raw, i) => {
      if (i >= NOTES_PER_REVIEW || !raw || typeof raw !== "object") {
        out.invalid++;
        return;
      }
      const r = raw as Record<string, unknown>;
      const text = typeof r.text === "string" ? oneLine(r.text) : "";
      const why = typeof r.why === "string" ? oneLine(r.why) : "";
      if (!text || text.length > NOTE_TEXT_MAX || !why || why.length > NOTE_WHY_MAX || hasMoney(text) || hasMoney(why)) {
        out.invalid++;
        return;
      }
      const key = wantKey(text);
      if (keys.has(key)) {
        out.duplicate++;
        return;
      }
      keys.add(key);
      const id = Number(
        db.get<{ id: number }>(sql`INSERT INTO clone_notes (text, why, status, run_id, created_by, created_at, updated_at)
          VALUES (${text}, ${why}, 'proposed', ${runId}, 'clone', ${at}, ${at}) RETURNING id`)!.id
      );
      out.added.push(getNote(id)!);
    });
    return out;
  });
}

/** 人間が自分で言った事の出どころ(SQL の IN に入れる形)。数える所と読む所で、同じ一覧を使う */
export const humanSourcesSql = () => sql.join(HUMAN_SOURCES.map((s) => sql`${s}`), sql`, `);

/**
 * 決まり文の後の文(【アプリ】の文)と、受付の get_mind に渡す、採った決まり(#1336)。
 * あなたの言葉(人間が自分で言った事)を先に新しい HUMAN_NOTES_READ 件、続けてクローンの決まりを新しい ADOPTED_NOTES_READ 件。
 * あなたの言葉は1日に何件も増えるので、クローンの決まりと別に数える(合わせて数えると、クローンの決まりが押し出される)
 */
export function promptNotes(): Note[] {
  const db = getDb();
  const human = db.all<NoteRow>(
    sql`SELECT * FROM clone_notes WHERE status = 'adopted' AND source IN (${humanSourcesSql()}) ORDER BY updated_at DESC, id DESC LIMIT ${HUMAN_NOTES_READ}`
  );
  const clone = db.all<NoteRow>(
    sql`SELECT * FROM clone_notes WHERE status = 'adopted' AND source NOT IN (${humanSourcesSql()}) ORDER BY updated_at DESC, id DESC LIMIT ${ADOPTED_NOTES_READ}`
  );
  return [...human, ...clone].map(toNote);
}

/**
 * 決まり文に書く1行。あなたの言葉には、出どころの印と訳を付ける
 * (秘書長の判断を直した決まりは、文が「本当はどうするか」だけなので、何の判断かを訳で渡す)
 */
export const noteLine = (n: Pick<Note, "text" | "source" | "why">) => (isHumanWords(n.source) ? `${noteMark(n.source)}${n.text}(${n.why})` : n.text);

/**
 * 人間が自分で言った事を、採った決まりとして残す(#1336)。受付の覚える札・秘書長の質問への答え・秘書長の判断の「違う」。
 * 人間の言葉なので、案にせず、すぐ採った決まりにする(行を作るのは人間。created_by = 'human')。
 * 文は1行にそろえるが、切らない(人間の言葉の終わりを落とさない)。HUMAN_NOTE_TEXT_MAX を越える時は断る。
 * 訳はアプリか受付が書いた物なので、訳の長さで切る。
 * 同じ文の決まりが採ってある時は、作らない。それがクローンの決まりなら、人間が確かめた事として、出どころと訳を人間の言葉に替える
 */
export function addHumanNote(text: string, why: string, source: NoteSource, sourceId: number | null, now = new Date()): Note {
  if (!isHumanWords(source)) throw new ValidationError("人間の言葉の出どころではありません");
  const t = oneLine(text);
  const w = clipLine(why, NOTE_WHY_MAX);
  if (!t || !w) throw new ValidationError("覚える文と訳を書いてください");
  if (t.length > HUMAN_NOTE_TEXT_MAX) throw new ValidationError(`覚える文は${HUMAN_NOTE_TEXT_MAX}字までです`);
  const at = now.toISOString();
  const twin = listNotes("adopted", 1000).find((n) => wantKey(n.text) === wantKey(t));
  if (twin && isHumanWords(twin.source)) return twin;
  if (twin) {
    getDb().run(sql`UPDATE clone_notes SET source = ${source}, source_id = ${sourceId}, why = ${w}, updated_at = ${at} WHERE id = ${twin.id}`);
    return getNote(twin.id)!;
  }
  const id = Number(
    getDb().get<{ id: number }>(sql`INSERT INTO clone_notes (text, why, status, source, source_id, run_id, created_by, created_at, updated_at)
      VALUES (${t}, ${w}, 'adopted', ${source}, ${sourceId}, NULL, 'human', ${at}, ${at}) RETURNING id`)!.id
  );
  return getNote(id)!;
}

/** 1行にそろえて、長い分を切る(切った時は終わりに「…」) */
export const clipLine = (s: string, max: number) => {
  const t = oneLine(s);
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/** 人間が決まりを採る(案だけ)・外す(案と採った物)。採った物だけを、次の回から読む */
export function actOnNote(id: number, action: unknown, now = new Date()): Note {
  const at = now.toISOString();
  const n = getNote(id);
  if (!n) throw new ValidationError("その決まりは見つかりませんでした");
  if (action === "adopt") {
    if (n.status === "adopted") return n;
    if (n.status === "dropped") throw new ValidationError("外した決まりは採れません");
    getDb().run(sql`UPDATE clone_notes SET status = 'adopted', updated_at = ${at} WHERE id = ${id}`);
    return getNote(id)!;
  }
  if (action === "drop") {
    if (n.status === "dropped") return n;
    getDb().run(sql`UPDATE clone_notes SET status = 'dropped', updated_at = ${at} WHERE id = ${id}`);
    return getNote(id)!;
  }
  throw new ValidationError("action は adopt・drop のどちらかです");
}

// ---- 動いた記録 ----

/** 動いている印が、この時間を過ぎても残っていたら、止まった(失敗した)と見る */
export const STALE_MS = 30 * 60_000;
export const STALE_ERROR = "30分たっても終わりませんでした(サーバーが途中で止まった時など)";

type RunRow = {
  id: number;
  kind: string;
  trigger: string;
  status: string;
  started_at: string;
  finished_at: string | null;
  usd: number;
  summary: string | null;
  error: string | null;
  stats: string | null;
  learned: string | null;
  satisfied: number | null;
};
const toRun = (r: RunRow): CloneRun => {
  let stats: ReviewStats | null = null;
  try {
    stats = r.stats ? (JSON.parse(r.stats) as ReviewStats) : null;
  } catch {
    stats = null;
  }
  let learned: string[] | null = null;
  try {
    const v = r.learned ? JSON.parse(r.learned) : null;
    learned = Array.isArray(v) ? v.map(String) : null;
  } catch {
    learned = null;
  }
  return {
    id: r.id,
    kind: r.kind as RunKind,
    trigger: r.trigger as RunTrigger,
    status: r.status as RunStatus,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
    usd: r.usd,
    summary: r.summary,
    error: r.error,
    stats,
    learned,
    satisfied: r.satisfied === null || r.satisfied === undefined ? null : r.satisfied === 1,
  };
};

export function getRun(id: number): CloneRun | null {
  const r = getDb().get<RunRow>(sql`SELECT * FROM clone_runs WHERE id = ${id}`);
  return r ? toRun(r) : null;
}

export function listRuns(limit = RUNS_SHOWN): CloneRun[] {
  return getDb()
    .all<RunRow>(sql`SELECT * FROM clone_runs ORDER BY id DESC LIMIT ${limit}`)
    .map(toRun);
}

/**
 * このサーバーの中で、いま動かしている回。止まった印から外す。
 * サーバーは使われない間は眠る(fly の suspend)。眠っても中身は残り、起きると続きから動く。
 * そのため、30分を過ぎても、ここにある回は止まった事にしない(再起動で消えた回だけを、止まったと見る)
 */
const live = globalThis as unknown as { __cloneLiveRun?: number | null };
export function setLiveRun(id: number | null): void {
  live.__cloneLiveRun = id;
}

/** 止まった印(STALE_MS より前に始めて、まだ動いている事になっている物)を、失敗にする */
function failStale(now: Date): void {
  const cutoff = new Date(now.getTime() - STALE_MS).toISOString();
  const mine = live.__cloneLiveRun ?? -1;
  getDb().run(
    sql`UPDATE clone_runs SET status = 'failed', finished_at = ${now.toISOString()}, error = ${STALE_ERROR} WHERE status = 'running' AND started_at < ${cutoff} AND id <> ${mine}`
  );
}

/** いま動いている回(止まった印は失敗にしてから見る) */
export function runningRun(now = new Date()): CloneRun | null {
  failStale(now);
  const r = getDb().get<RunRow>(sql`SELECT * FROM clone_runs WHERE status = 'running' ORDER BY id DESC LIMIT 1`);
  return r ? toRun(r) : null;
}

/**
 * 回を始める印を付ける。ほかの回が動いていれば null(一度に動くのは1回だけ)。
 * 確かめと印は1つの書き込みの中でする(2つの口が同時に始めない)
 */
export function claimRun(kind: RunKind, trigger: RunTrigger, now = new Date()): CloneRun | null {
  const db = getDb();
  return db.transaction(() => {
    if (runningRun(now)) return null;
    const id = Number(db.get<{ id: number }>(sql`INSERT INTO clone_runs (kind, trigger, status, started_at) VALUES (${kind}, ${trigger}, 'running', ${now.toISOString()}) RETURNING id`)!.id);
    return getRun(id);
  });
}

/** 動かさずに止めた回を残す(鍵が無い・月の上限に近い) */
export function recordSkip(kind: RunKind, trigger: RunTrigger, reason: string, now = new Date()): CloneRun {
  const at = now.toISOString();
  const id = Number(
    getDb().get<{ id: number }>(sql`INSERT INTO clone_runs (kind, trigger, status, started_at, finished_at, error) VALUES (${kind}, ${trigger}, 'skipped', ${at}, ${at}, ${reason}) RETURNING id`)!.id
  );
  return getRun(id)!;
}

/** 回の費用を足す(呼ぶたびに残す。途中で失敗しても、使った分は残る) */
export function addRunCost(id: number, usd: number): void {
  getDb().run(sql`UPDATE clone_runs SET usd = usd + ${usd} WHERE id = ${id}`);
}

export function finishRun(
  id: number,
  r: { status: "ok" | "failed"; summary?: string | null; error?: string | null; stats?: ReviewStats | null; learned?: string[] | null; satisfied?: boolean | null },
  now = new Date()
): CloneRun {
  const satisfied = r.satisfied === undefined || r.satisfied === null ? null : r.satisfied ? 1 : 0;
  getDb().run(sql`UPDATE clone_runs SET status = ${r.status}, finished_at = ${now.toISOString()}, summary = ${r.summary ?? null}, error = ${r.error ?? null},
    stats = ${r.stats ? JSON.stringify(r.stats) : null}, learned = ${r.learned ? JSON.stringify(r.learned) : null}, satisfied = ${satisfied}
    WHERE id = ${id} AND status = 'running'`);
  return getRun(id)!;
}

/** 種類と起こり方ごとの、いちばん新しい回(status を渡せば、その状態の物だけ) */
export function lastRun(kind: RunKind, trigger: RunTrigger, status?: RunStatus): CloneRun | null {
  const r = status
    ? getDb().get<RunRow>(sql`SELECT * FROM clone_runs WHERE kind = ${kind} AND trigger = ${trigger} AND status = ${status} ORDER BY started_at DESC, id DESC LIMIT 1`)
    : getDb().get<RunRow>(sql`SELECT * FROM clone_runs WHERE kind = ${kind} AND trigger = ${trigger} ORDER BY started_at DESC, id DESC LIMIT 1`);
  return r ? toRun(r) : null;
}

/** その種類の、いちばん新しい回(起こり方は問わない。止めた記録は入れない)。秘書長の質問の回(#1336)の間隔を見る */
export function lastActiveRun(kind: RunKind): CloneRun | null {
  const r = getDb().get<RunRow>(sql`SELECT * FROM clone_runs WHERE kind = ${kind} AND status <> 'skipped' ORDER BY started_at DESC, id DESC LIMIT 1`);
  return r ? toRun(r) : null;
}

/** その種類の、since より後に失敗した回の数 */
export function failedRuns(kind: RunKind, since: string): number {
  return getDb().get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM clone_runs WHERE kind = ${kind} AND status = 'failed' AND started_at >= ${since}`)!.n;
}

/** いちばん新しい、うまくいった週のふり返り */
export function lastReview(): CloneRun | null {
  const r = getDb().get<RunRow>(sql`SELECT * FROM clone_runs WHERE kind = 'review' AND status = 'ok' ORDER BY started_at DESC, id DESC LIMIT 1`);
  return r ? toRun(r) : null;
}

// ---- ふり返りの数(アプリが数える。クローンには数えさせない) ----

export interface WantStats {
  /** 出した案の数 */
  proposed: number;
  /** そのまま決めた数 */
  asIs: number;
  /** 直して決めた数 */
  edited: number;
  /** 案のまま外した数(決めた後で外した物は入れない) */
  dropped: number;
  /** まだ人間が見ていない案の数 */
  pending: number;
  /** そのまま決めた割合 = そのまま ÷(そのまま + 直した + 外した)。どれも0なら null */
  asIsRate: number | null;
}

export interface ReviewStats {
  /** 週の始まりと終わり(ISO)。週 = 終わりから7日前まで */
  from: string;
  to: string;
  week: WantStats;
  all: WantStats;
  /** この週のクローンの費用(ドル) */
  weekUsd: number;
  /** ふり返りで出した決まりの案の数(残した・形が違って外した・重なって外した) */
  notes?: { added: number; invalid: number; duplicate: number };
}

/**
 * from から後の数(null なら、これまでの全部)。
 * 人間が選んだ時刻で数える: 決めた物は decided_at、案のまま外した物は dropped_at。まだ見ていない案は、その間に出した物のうち今も案の物
 */
export function wantStats(fromIso: string | null): WantStats {
  const from = fromIso ?? "";
  const n = (q: ReturnType<typeof sql>) => getDb().get<{ n: number }>(q)?.n ?? 0;
  const proposed = n(sql`SELECT count(*) AS n FROM clone_wants WHERE created_at >= ${from}`);
  const asIs = n(sql`SELECT count(*) AS n FROM clone_wants WHERE decided_at IS NOT NULL AND decided_at >= ${from} AND edited = 0`);
  const edited = n(sql`SELECT count(*) AS n FROM clone_wants WHERE decided_at IS NOT NULL AND decided_at >= ${from} AND edited = 1`);
  const dropped = n(sql`SELECT count(*) AS n FROM clone_wants WHERE status = 'dropped' AND decided_at IS NULL AND dropped_at >= ${from}`);
  const pending = n(sql`SELECT count(*) AS n FROM clone_wants WHERE status = 'proposed' AND created_at >= ${from}`);
  const judged = asIs + edited + dropped;
  return { proposed, asIs, edited, dropped, pending, asIsRate: judged === 0 ? null : asIs / judged };
}

/** 案の数(画面の「クローン(N)」)。まだ見ていない、やりたい事の案と決まりの案 */
export function pendingCount(): number {
  const db = getDb();
  const w = db.get<{ n: number }>(sql`SELECT count(*) AS n FROM clone_wants WHERE status = 'proposed'`)?.n ?? 0;
  const nn = db.get<{ n: number }>(sql`SELECT count(*) AS n FROM clone_notes WHERE status = 'proposed'`)?.n ?? 0;
  return w + nn;
}
