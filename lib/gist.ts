/**
 * タスクの中身を思い出すための3行(#1744・#1753)。番号の小さな窓と、頭の地図の枝が、同じ物を出す。
 * - 何のためか: lib/purpose.ts
 * - 最後に決まった事: AI が報告に書いた1行(decided)。人間の答えの方が新しければ、その答えの言葉
 * - 次に決まれば進む事: 開いている質問・報告の「決める事」・待っている前提・待っている相手
 */
import { and, desc, eq, inArray, isNotNull, isNull, lt, notLike, sql } from "drizzle-orm";
import { getDb } from "./db";
import { prerequisitesOf } from "./deps";
import { purposeLines } from "./purpose";
import { chosenWords, DECIDED_NONE, firstLine, readDecisions } from "./reportDecisions";
import { activityLog, questions, tasks, type TaskRow } from "./schema";
import { isReportPending } from "./transitions";

export interface Gist {
  purpose: string | null;
  decided: { text: string; at: string } | null;
  next: string | null;
}

/** 1行の長さ。スマホの幅で2行まで */
const LINE_MAX = 60;
const cut = (s: string, max = LINE_MAX): string => {
  const chars = Array.from(s.replace(/\s+/g, " ").trim());
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : chars.join("");
};

/** 質問・報告の文から、見出しと飾りを除いた最初の行 */
export function plainFirstLine(text: string): string {
  for (const raw of text.split("\n")) {
    const l = raw.trim();
    if (!l || /^#{1,6}\s/.test(l) || /^[-|=:\s]+$/.test(l) || /^【?何の話か】?$/.test(l.replace(/\*/g, ""))) continue;
    return l
      .replace(/^\*\*何の話か\*\*[::]?\s*/, "")
      .replace(/^[-*・>]\s+/, "")
      .replace(/\*\*|`/g, "")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  }
  return "";
}

/**
 * 質問の文から、答えてほしい事の1文。決まり(#653)どおりの質問は、先に「何の話か」を書くので、最初の行は経緯になる(36回目のレビュー)。
 * 「〜か」「〜?」で終わる最初の文を採り、無ければ最初の行
 */
export function askLine(text: string): string {
  for (const raw of text.split("\n")) {
    const l = plainFirstLine(raw);
    if (!l || l.startsWith("|")) continue;
    const ask = l.match(/[^。??!!]+[。??!!]*/g)?.find((s) => /(?:か[。]?|[??])$/.test(s.trim()));
    if (ask) return ask.trim().replace(/^\d+[.)]\s*/, "").replace(/。$/, "");
  }
  return plainFirstLine(text);
}

/** 取り下げた質問の答えの頭(lib/tasks.ts が書く)。答えではないので、決まった事に数えない */
const WITHDRAWN = "(取り下げ:%";

interface Said {
  text: string;
  at: string;
}
const newer = (a: Said | undefined, b: Said): Said => (!a || b.at > a.at ? b : a);

/**
 * 最後に決まった事。AI の1行と、人間の答え(質問の答え・報告の選択肢)の、新しい方。
 * nightFrom は、夜に預かっている時の始まり(#1748)。その後に AI が書いた1行は、朝まで出さない
 */
export function decidedOf(ids: readonly string[], nightFrom: string | null = null): Map<string, Said> {
  const out = new Map<string, Said>();
  if (ids.length === 0) return out;
  const db = getDb();
  const put = (id: string, s: Said) => s.text && out.set(id, newer(out.get(id), s));
  const answered = db
    .select({ taskId: questions.taskId, answer: questions.answer, by: questions.answeredBy, at: questions.answeredAt })
    .from(questions)
    .where(and(inArray(questions.taskId, [...ids]), isNotNull(questions.answeredAt), isNotNull(questions.answer), notLike(questions.answer, WITHDRAWN)))
    .all();
  for (const q of answered) put(q.taskId, { text: cut(`${q.by === "human" ? "あなた" : "秘書"}の答え: ${firstLine(q.answer!)}`), at: q.at! });
  const said = db
    .select({ taskId: activityLog.taskId, detail: activityLog.detail, at: activityLog.createdAt })
    .from(activityLog)
    .where(
      and(
        inArray(activityLog.taskId, [...ids]),
        eq(activityLog.action, "comment"),
        sql`json_valid(${activityLog.detail})`,
        sql`((json_extract(${activityLog.detail}, '$.kind') = 'report' AND json_extract(${activityLog.detail}, '$.decided') IS NOT NULL)
          OR (json_extract(${activityLog.detail}, '$.kind') = 'reject' AND json_extract(${activityLog.detail}, '$.picks') IS NOT NULL))`
      )
    )
    .all();
  for (const r of said) {
    const d = JSON.parse(r.detail!) as { kind: string; text?: string; decided?: unknown };
    if (d.kind === "report") {
      if (d.decided !== DECIDED_NONE && !(nightFrom && r.at >= nightFrom)) put(r.taskId, { text: cut(String(d.decided)), at: r.at });
    } else {
      const words = chosenWords(String(d.text ?? ""));
      if (words.length > 0) put(r.taskId, { text: cut(`あなたの答え: ${words.join(" / ")}`), at: r.at });
    }
  }
  return out;
}

/** 人間が最後に書いた時刻(返信・差し戻し・答え)と、AI が最後に decided を書いた時刻(「なし」も含む)・最後に報告した時刻 */
function talkOf(ids: readonly string[]): Map<string, { spoke: string; wrote: string; reported: string }> {
  if (ids.length === 0) return new Map();
  const kind = sql`json_extract(${activityLog.detail}, '$.kind')`;
  return new Map(
    getDb()
      .select({
        id: activityLog.taskId,
        spoke: sql<string>`coalesce(max(CASE WHEN ${activityLog.actor} = 'human' AND coalesce(${kind}, '') NOT IN ('note', 'withdraw') THEN ${activityLog.createdAt} END), '')`,
        wrote: sql<string>`coalesce(max(CASE WHEN ${kind} = 'report' AND json_extract(${activityLog.detail}, '$.decided') IS NOT NULL THEN ${activityLog.createdAt} END), '')`,
        reported: sql<string>`coalesce(max(CASE WHEN ${kind} = 'report' THEN ${activityLog.createdAt} END), '')`,
      })
      .from(activityLog)
      .where(and(inArray(activityLog.taskId, [...ids]), eq(activityLog.action, "comment"), sql`json_valid(${activityLog.detail})`))
      .groupBy(activityLog.taskId)
      .all()
      .map((r) => [r.id, r])
  );
}

/**
 * 報告に「最後に決まった事」の1行が要るか(#1744)。前の報告の後に人間が何か書いていれば要る(決まった事が無ければ「なし」)。
 * 書かせないと、頭の地図には答えの言葉(「1ア」の選択肢や「本番に出す」)しか残らず、後で読んで分からない
 */
export function needsDecided(taskId: string): boolean {
  const t = talkOf([taskId]).get(taskId);
  return !!t && t.spoke > t.reported;
}

/** 「最後に決まった事」が、人間の最後の言葉より古いかもしれないか。答えそのものを出している時は、古くない */
export function maybeOld(ids: readonly string[], decidedAt: string): boolean {
  const talks = [...talkOf(ids).values()];
  const wrote = talks.reduce((m, t) => (t.wrote > m ? t.wrote : m), decidedAt);
  // 答えの記録は、答えた時刻より少し後に残る。同じ答えを「新しい言葉」に数えない
  const slack = new Date(Date.parse(wrote) + 2000).toISOString();
  return talks.some((t) => t.spoke > slack);
}

/** 次に決まれば進む事。どれも無ければ null(AI か人間が、そのまま進められる)。nightFrom の後に AI が書いた質問と報告は、出さない */
export function nextOf(row: Pick<TaskRow, "id" | "status" | "reportedAt" | "waitingFor">, nightFrom: string | null = null): string | null {
  const db = getDb();
  if (row.status === "done" || row.status === "archived") return null;
  const q = db.select({ text: questions.text }).from(questions).where(and(eq(questions.taskId, row.id), isNull(questions.answeredAt), nightFrom ? lt(questions.createdAt, nightFrom) : undefined)).orderBy(desc(questions.id)).get();
  if (q) return `${cut(askLine(q.text))}(あなたが答える)`;
  if (nightFrom && (row.status === "waiting" || (isReportPending(row) && row.reportedAt! >= nightFrom))) return null;
  if (isReportPending(row)) {
    const r = db.get<{ detail: string } | undefined>(
      sql`SELECT detail FROM activity_log WHERE task_id = ${row.id} AND action = 'comment' AND json_valid(detail) AND json_extract(detail, '$.kind') = 'report'
        ORDER BY created_at DESC, id DESC LIMIT 1`
    );
    const asks = r ? readDecisions((JSON.parse(r.detail) as { decisions?: unknown }).decisions) : [];
    if (asks.length === 0) return "あなたが報告を読んで、選ぶ";
    return `${cut(asks[0].ask)}(${asks.length > 1 ? `ほか${asks.length - 1}つ。` : ""}あなたが決める)`;
  }
  if (row.waitingFor) return cut(`${row.waitingFor} の返事`);
  const pre = prerequisitesOf(row.id).filter((d) => d.status !== "done" && d.status !== "archived");
  if (pre.length > 0) return cut(`#${pre[0].seq}「${Array.from(pre[0].title).slice(0, 24).join("")}」${pre.length > 1 ? `ほか${pre.length - 1}件` : ""}が済む事`);
  return null;
}

/** 3行をまとめて読む */
export function gistsOf(rows: readonly TaskRow[], nightFrom: string | null = null): Map<string, Gist> {
  const purposes = purposeLines(rows);
  const decided = decidedOf(rows.map((r) => r.id), nightFrom);
  return new Map(rows.map((r) => [r.id, { purpose: purposes.get(r.id) ?? null, decided: decided.get(r.id) ?? null, next: nextOf(r, nightFrom) }]));
}

/** タスクの番号から、行を読む */
export function rowsBySeq(seqs: readonly number[]): TaskRow[] {
  return seqs.length ? getDb().select().from(tasks).where(inArray(tasks.seq, [...seqs])).all() : [];
}
