/**
 * 秘書(#1371。前の秘書長 #1336)からの質問。秘書が、人間の決め方で分からない所を、人間に聞く。人間が決めた作る順の1(質問617)。
 *
 * - 作るのは窓の外の回(lib/clone/run.ts の asks)。毎時の確かめで、その日の初めに1回動く。秘書の画面の「質問を作る」でも動く
 * - 1日の数は決めない(#1371。人間は「納得するまで1日に何個でもいい」と書いた)。答えていない数だけ、3つまでにする
 *   - 人間が答えると、秘書がまだ確かめたい事があれば、次の質問の回をすぐ動かす(続けて聞く。lib/clone/run.ts の kickAsksChain)
 *   - 秘書が「今はこれで十分」と言ったら、続けない。人間は「今日はここまで」で、その日(日本時間)の質問を止められる
 * - 材料: 決めたやりたい事・採った決まり・人間が秘書の下書きと違う答えを選んだ物・秘書の判断に「違う」と答えた物。
 *   違った物は「なぜ違ったか」の質問になる。1回に1つまで。同じ違いは二度聞かない
 * - 質問は窓の上(「秘書からの質問」)に1つずつ出す。通知は送らない
 * - 人間が答えると、「問い → 答え」を採った決まりにする(あなたの言葉)。秘書は、窓でも窓の外でも次から読む。
 *   「今は答えない」は、決まりを作らずに閉じる
 */
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { ValidationError } from "../tasks";
import { getAiAliases } from "../aliases";
import { aiDisplayName } from "../aiName";
import { ASKS_STOP_KEY, chatSetting, putChatSetting } from "../chat/settings";
import { tokyoDay } from "../chat/time";
import { hasSecret, HUMAN_NOTE_TEXT_MAX } from "./chiefRules";
import { addHumanNote, clipLine, hasMoney, listNotes, listWants, oneLine, wantKey } from "./store";
import { REPORT_ACTION_LABEL } from "./outcome";

/** 答えていない質問の数の上限。これだけあれば、新しく作らない(窓には1つずつ出す) */
export const ASKS_OPEN_MAX = 3;
/** 秘書の画面に出す「この24時間に作った数」の長さ(ミリ秒)。数えるだけで、止めには使わない */
export const ASKS_DAY_MS = 24 * 3_600_000;
/** 「今日はここまで」を押した日(日本時間の YYYY-MM-DD)を置く設定の名前 */
const STOP_KEY = ASKS_STOP_KEY;
/** 質問の文・選択肢・聞く訳・答えの長さの上限(字) */
export const ASK_TEXT_MAX = 200;
export const ASK_OPTION_MAX = 40;
export const ASK_WHY_MAX = 120;
export const ASK_ANSWER_MAX = 300;
/** 選択肢の数の上限(0なら、書いて答える) */
export const ASK_OPTIONS_MAX = 4;
/** 1回に作る「なぜ違ったか」の質問の数の上限 */
export const ASK_DIFFS_PER_RUN = 1;
/** 「なぜ違ったか」の材料にする、違った物の新しさ(日)と数 */
export const ASK_DIFF_DAYS = 30;
export const ASK_DIFFS_READ = 10;
/**
 * 違った下書きを材料にするまで待つ時間(ミリ秒。#1439)。人間は返事の後に、一言の訳を書ける。
 * 書いている間に質問ができないよう、返事から少し待つ(訳を書けば、その下書きは材料から外れる)
 */
export const ASK_DIFF_GRACE_MS = 10 * 60_000;
/** 同じ質問を出し直さないために比べる、前の質問の新しさ(日) */
export const ASK_REPEAT_DAYS = 60;
/** 答えから作る決まりで、問いを残す最短の長さ(字)。答えが長い時も、何の問いかが分かるように */
const ASK_NOTE_Q_MIN = 20;
/** 答えから作る決まりの訳 */
export const ASK_NOTE_WHY = "秘書からの質問への答え";

export type AskStatus = "open" | "answered" | "dismissed";

export interface Ask {
  id: number;
  text: string;
  options: string[];
  why: string;
  status: AskStatus;
  answer: string | null;
  /** 「なぜ違ったか」の質問の元(draft:番号 か judgment:番号)。ほかの質問は null */
  about: string | null;
  noteId: number | null;
  runId: number | null;
  createdAt: string;
  answeredAt: string | null;
}

type AskRow = {
  id: number;
  text: string;
  options: string;
  why: string;
  status: string;
  answer: string | null;
  about: string | null;
  note_id: number | null;
  run_id: number | null;
  created_at: string;
  answered_at: string | null;
};

function toAsk(r: AskRow): Ask {
  let options: string[] = [];
  try {
    const v = JSON.parse(r.options);
    if (Array.isArray(v)) options = v.map(String);
  } catch {
    options = [];
  }
  return {
    id: r.id,
    text: r.text,
    options,
    why: r.why,
    status: r.status as AskStatus,
    answer: r.answer,
    about: r.about,
    noteId: r.note_id,
    runId: r.run_id,
    createdAt: r.created_at,
    answeredAt: r.answered_at,
  };
}

export function getAsk(id: number): Ask | null {
  const r = getDb().get<AskRow>(sql`SELECT * FROM clone_asks WHERE id = ${id}`);
  return r ? toAsk(r) : null;
}

/** 答えていない質問(古い順 = 待たせている順)。受付の窓の上に出す */
export function listOpenAsks(): Ask[] {
  return getDb()
    .all<AskRow>(sql`SELECT * FROM clone_asks WHERE status = 'open' ORDER BY created_at, id`)
    .map(toAsk);
}

/** 新しい質問から limit 件(どの状態でも)。クローンの画面と、次の回に渡す */
export function recentAsks(limit = 10): Ask[] {
  return getDb()
    .all<AskRow>(sql`SELECT * FROM clone_asks ORDER BY created_at DESC, id DESC LIMIT ${limit}`)
    .map(toAsk);
}

/** 答えていない質問の数(受付を開くボタンの小さな数) */
export function openAskCount(): number {
  return getDb().get<{ n: number }>(sql`SELECT count(*) AS n FROM clone_asks WHERE status = 'open'`)?.n ?? 0;
}

/** その時刻から後に作った質問の数 */
export function asksCreatedSince(iso: string): number {
  return getDb().get<{ n: number }>(sql`SELECT count(*) AS n FROM clone_asks WHERE created_at >= ${iso}`)?.n ?? 0;
}

/**
 * 今、新しく作ってよい数。答えていない数が上限(3つ)に届くまで。1日の数は決めない(#1371)。
 * 「今日はここまで」の日は0
 */
export function asksRoom(now = new Date()): number {
  if (asksStoppedToday(now)) return 0;
  return Math.max(0, ASKS_OPEN_MAX - openAskCount());
}

/** 作れない訳(人間に見せる)。作れるなら null */
export function asksFullReason(now = new Date()): string | null {
  if (asksStoppedToday(now)) return "「今日はここまで」にしています。明日(日本時間の0時から)、また聞きます";
  if (openAskCount() >= ASKS_OPEN_MAX) return `答えていない質問が${ASKS_OPEN_MAX}つあります。窓で答えるか「今は答えない」を押すと、また作れます`;
  return null;
}

// ---- 今日はここまで(#1371) ----

/** 人間が、今日(日本時間)の質問を止めているか */
export function asksStoppedToday(now = new Date()): boolean {
  return chatSetting(STOP_KEY) === tokyoDay(now);
}

/** 「今日はここまで」。日本時間の次の日まで、新しい質問を作らない。答えていない質問は、明日また窓に出す */
export function stopAsksToday(now = new Date()): void {
  putChatSetting(STOP_KEY, tokyoDay(now));
}

/** 「今日はここまで」をやめる(押し間違えた時) */
export function resumeAsks(): void {
  putChatSetting(STOP_KEY, null);
}

/** 窓に出す、答えていない質問。「今日はここまで」の日は出さない(明日また出す) */
export function visibleOpenAsks(now = new Date()): Ask[] {
  return asksStoppedToday(now) ? [] : listOpenAsks();
}

/** 窓を開くボタンに出す数。「今日はここまで」の日は0 */
export function visibleOpenAskCount(now = new Date()): number {
  return asksStoppedToday(now) ? 0 : openAskCount();
}

// ---- 材料(なぜ違ったか) ----

export interface AskDiff {
  /** 回の中の番号(1から)。質問の diff に入れる */
  n: number;
  /** 何の違いか。draft:下書きの番号 か judgment:札の番号 */
  about: string;
  /** 決まり文の後の文に書く1行(場所と、クローン・秘書長の案と、人間が選んだ物) */
  line: string;
  at: string;
}

const clip = (s: string, n: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

/** 前に聞いた違い(どの状態の質問でも)。同じ違いは二度聞かない */
function askedAbout(): Set<string> {
  return new Set(
    getDb()
      .all<{ about: string }>(sql`SELECT about FROM clone_asks WHERE about IS NOT NULL`)
      .map((r) => r.about)
  );
}

/**
 * 人間がクローンや秘書長と違う物を選んだ物のうち、まだ聞いていない物(新しい順に ASK_DIFFS_READ 件)。
 * 聞いた物は、数を絞る前に SQL で外す(先に絞ると、聞いた物が枠を埋め、まだ聞いていない古い物が隠れる)
 * - クローンの下書きと違う答え(直して送った・ほかの答え。lib/clone/outcome.ts)。
 *   人間が一言の訳を添えた物は外す(訳が決め手の答え。#1439)。返事から ASK_DIFF_GRACE_MS の内の物も、訳を書く間は待つ
 * - 秘書長の判断の札に「違う」と答えた物(受付の札。lib/chat/chief.ts)
 */
export function askDiffs(now = new Date()): AskDiff[] {
  const db = getDb();
  const since = new Date(now.getTime() - ASK_DIFF_DAYS * 86_400_000).toISOString();
  const settled = new Date(now.getTime() - ASK_DIFF_GRACE_MS).toISOString();
  const aliases = getAiAliases();
  const drafts = db.all<{
    id: number;
    target_kind: string;
    ai: string;
    draft: string;
    status: string;
    human_choice: string | null;
    resolved_at: string;
    seq: number | null;
    title: string | null;
    qtext: string | null;
  }>(
    sql`SELECT d.id, d.target_kind, d.ai, d.draft, d.status, d.human_choice, d.resolved_at, t.seq, t.title, q.text AS qtext
      FROM clone_drafts d LEFT JOIN tasks t ON t.id = d.task_id
      LEFT JOIN questions q ON d.target_kind = 'question' AND q.id = CAST(d.target_id AS INTEGER)
      WHERE d.status IN ('edited', 'other') AND d.resolved_at >= ${since} AND d.resolved_at <= ${settled} AND d.human_reason IS NULL
        AND json_extract(d.draft, '$.tapped') IS NULL
        AND NOT EXISTS (SELECT 1 FROM clone_asks k WHERE k.about = 'draft:' || d.id)
      ORDER BY d.resolved_at DESC, d.id DESC LIMIT ${ASK_DIFFS_READ}`
  );
  const out: Omit<AskDiff, "n">[] = [];
  for (const d of drafts) {
    const about = `draft:${d.id}`;
    let body: Record<string, unknown> = {};
    try {
      const v = JSON.parse(d.draft);
      if (v && typeof v === "object") body = v as Record<string, unknown>;
    } catch {
      body = {};
    }
    const who = aiDisplayName(d.ai.replace(/^ai:/, ""), aliases);
    const where = `#${d.seq ?? "?"}「${clip(d.title ?? "", 40)}」`;
    const mine =
      d.target_kind === "question"
        ? String(body.answer ?? "")
        : `${REPORT_ACTION_LABEL[String(body.action)] ?? String(body.action ?? "")}${typeof body.rejectText === "string" ? `: ${body.words || body.rejectText}` : ""}`;
    const what = d.target_kind === "question" ? `質問「${clip(d.qtext ?? "", 60)}」` : "報告";
    const how = d.status === "edited" ? "直して送った" : "ほかの答え";
    out.push({
      about,
      at: d.resolved_at,
      line: `${who}の${what}(${where}): あなたの下書き「${clip(mine, 60)}」 → 人間「${clip(d.human_choice ?? "", 60)}」(${how})`,
    });
  }
  const judgments = db.all<{ id: number; title: string; description: string | null; changes: string | null; applied_at: string }>(
    sql`SELECT id, title, description, changes, applied_at FROM chat_proposals
      WHERE kind = 'judgment' AND applied_at IS NOT NULL AND applied_at >= ${since} AND json_valid(changes) AND json_extract(changes, '$.verdict') = 'differed'
        AND NOT EXISTS (SELECT 1 FROM clone_asks k WHERE k.about = 'judgment:' || chat_proposals.id)
      ORDER BY applied_at DESC, id DESC LIMIT ${ASK_DIFFS_READ}`
  );
  for (const j of judgments) {
    const about = `judgment:${j.id}`;
    let answer = "";
    try {
      answer = String((JSON.parse(j.changes ?? "{}") as { answer?: unknown }).answer ?? "");
    } catch {
      answer = "";
    }
    out.push({
      about,
      at: j.applied_at,
      line: `あなたの判断「${clip(j.title, 60)}」: あなた「${clip(j.description ?? "", 60)}」 → 人間「違う」${answer.trim() ? `(本当は「${clip(answer, 60)}」)` : "(本当はどうするかは書かなかった)"}`,
    });
  }
  out.sort((a, b) => b.at.localeCompare(a.at) || a.about.localeCompare(b.about));
  return out.slice(0, ASK_DIFFS_READ).map((d, i) => ({ ...d, n: i + 1 }));
}

/** 質問の回の材料があるか。決めたやりたい事・採った決まり・聞いていない違いの、どれも無ければ聞く事が無い */
export function asksHaveMaterial(now = new Date()): boolean {
  return listWants("decided").length > 0 || listNotes("adopted", 1).length > 0 || askDiffs(now).length > 0;
}

// ---- クローンが質問を作る(propose_asks) ----

export interface AsksOutcome {
  added: Ask[];
  /** 形が決まりと違って外した数(長さ・選択肢の数・お金の額・秘密・違いの番号・なぜ違ったかの2つ目) */
  invalid: number;
  /** 前の質問と同じで外した数 */
  duplicate: number;
  /** 答えていない数の上限(と「今日はここまで」)で外した数 */
  capped: number;
}

const bad = (s: string) => hasMoney(s) || hasSecret(s);

/**
 * クローンの質問を残す。形の違う物と、前の質問と同じ物は外す(回は止めない)。
 * 作る数は、ここで上限(asksRoom)までにする。決まり文の数を、クローンが読み違えても越えない。
 * diff は「なぜ違ったか」の質問だけ。渡した違いの番号で受け、1回に ASK_DIFFS_PER_RUN 件まで
 */
export function proposeAsks(items: unknown[], diffs: AskDiff[], runId: number | null, now = new Date()): AsksOutcome {
  const db = getDb();
  const at = now.toISOString();
  return db.transaction(() => {
    let room = asksRoom(now);
    const since = new Date(now.getTime() - ASK_REPEAT_DAYS * 86_400_000).toISOString();
    const keys = new Set(
      db
        .all<{ text: string }>(sql`SELECT text FROM clone_asks WHERE status = 'open' OR created_at >= ${since}`)
        .map((r) => wantKey(r.text))
    );
    const asked = askedAbout();
    let diffAsks = 0;
    const out: AsksOutcome = { added: [], invalid: 0, duplicate: 0, capped: 0 };
    for (const raw of items) {
      if (!raw || typeof raw !== "object") {
        out.invalid++;
        continue;
      }
      const r = raw as Record<string, unknown>;
      const text = typeof r.text === "string" ? oneLine(r.text) : "";
      const why = typeof r.why === "string" ? oneLine(r.why) : "";
      const rawOptions = r.options ?? [];
      const options = Array.isArray(rawOptions) ? rawOptions.map((o) => (typeof o === "string" ? oneLine(o) : "")) : null;
      const diff = r.diff ?? null;
      const okShape =
        text.length >= 1 &&
        text.length <= ASK_TEXT_MAX &&
        why.length >= 1 &&
        why.length <= ASK_WHY_MAX &&
        options !== null &&
        options.length <= ASK_OPTIONS_MAX &&
        options.every((o) => o.length >= 1 && o.length <= ASK_OPTION_MAX) &&
        new Set(options.map(wantKey)).size === options.length &&
        !bad(text) &&
        !bad(why) &&
        !options.some(bad) &&
        (diff === null || (typeof diff === "number" && Number.isInteger(diff) && diff >= 1 && diff <= diffs.length));
      if (!okShape) {
        out.invalid++;
        continue;
      }
      const about = diff === null ? null : diffs[(diff as number) - 1].about;
      if (about !== null && (diffAsks >= ASK_DIFFS_PER_RUN || asked.has(about))) {
        out.invalid++;
        continue;
      }
      const key = wantKey(text);
      if (keys.has(key)) {
        out.duplicate++;
        continue;
      }
      if (room <= 0) {
        out.capped++;
        continue;
      }
      keys.add(key);
      if (about !== null) {
        diffAsks++;
        asked.add(about);
      }
      room--;
      const id = Number(
        db.get<{ id: number }>(sql`INSERT INTO clone_asks (text, options, why, status, about, run_id, created_at)
          VALUES (${text}, ${JSON.stringify(options)}, ${why}, 'open', ${about}, ${runId}, ${at}) RETURNING id`)!.id
      );
      out.added.push(getAsk(id)!);
    }
    return out;
  });
}

// ---- 人間が答える・今は答えない ----

/**
 * 答えから作る決まりの文(「問い → 答え」)。人間の答えは切らずに、全部残す(#1336 のレビュー)。
 * 切るのは問いだけ。あなたの言葉の長さ(HUMAN_NOTE_TEXT_MAX)の残りに収め、問いは ASK_NOTE_Q_MIN 字までは残す
 */
export function askNoteText(question: string, answer: string): string {
  const a = oneLine(answer);
  const q = oneLine(question);
  const room = HUMAN_NOTE_TEXT_MAX - a.length - " → ".length;
  const head = q.length <= room ? q : clipLine(q, Math.max(room, ASK_NOTE_Q_MIN));
  return `${head} → ${a}`;
}

/** 人間の答えに、秘密らしき物があるか。あれば、人間に見せる断りの文。お金の額は断らない(人間の決め方の言葉のため) */
export function secretRefusal(answer: string): string | null {
  return hasSecret(answer)
    ? "パスワード・カード番号・口座番号・鍵らしき物があります。決まりは Claude に送るので、残せません。その所を消して、書き直してください"
    : null;
}

/**
 * 人間が答える(選択肢を押した・書いて送った)。人間の画面の口(app/api/clone/asks)だけが呼ぶ。
 * 答えを「問い → 答え」の決まりにし、すぐ採った決まりにする(あなたの言葉。lib/clone/store.ts の addHumanNote)
 */
export function answerAsk(id: number, raw: unknown, now = new Date()): Ask {
  const db = getDb();
  return db.transaction(() => {
    const a = getAsk(id);
    if (!a) throw new ValidationError("その質問は見つかりませんでした");
    if (a.status === "answered") throw new ValidationError("もう答えた質問です");
    if (a.status === "dismissed") throw new ValidationError("「今は答えない」にした質問です");
    const answer = typeof raw === "string" ? oneLine(raw) : "";
    if (!answer) throw new ValidationError("選択肢を押すか、答えを書いてください");
    if (answer.length > ASK_ANSWER_MAX) throw new ValidationError(`答えは${ASK_ANSWER_MAX}字までです`);
    const secret = secretRefusal(answer);
    if (secret) throw new ValidationError(secret);
    const note = addHumanNote(askNoteText(a.text, answer), ASK_NOTE_WHY, "answer", a.id, now);
    db.run(sql`UPDATE clone_asks SET status = 'answered', answer = ${answer}, answered_at = ${now.toISOString()}, note_id = ${note.id} WHERE id = ${id}`);
    return getAsk(id)!;
  });
}

/** 「今は答えない」。決まりは作らずに閉じる。答えた質問は閉じ直さない */
export function dismissAsk(id: number, now = new Date()): Ask {
  const a = getAsk(id);
  if (!a) throw new ValidationError("その質問は見つかりませんでした");
  if (a.status === "answered") throw new ValidationError("もう答えた質問です");
  if (a.status === "dismissed") return a;
  getDb().run(sql`UPDATE clone_asks SET status = 'dismissed', answered_at = ${now.toISOString()} WHERE id = ${id}`);
  return getAsk(id)!;
}

/** 窓と秘書の画面に渡す、数の決まり */
export const ASK_LIMITS = { answer: ASK_ANSWER_MAX, openMax: ASKS_OPEN_MAX } as const;
