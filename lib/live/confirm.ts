/**
 * 声で頼まれた事のうち、戻せない物(#1846。人間が決めた): 削除・質問への答え・報告に続けて依頼。
 * 中身を読み上げ、人間が「はい」と答えてから行う。話し相手の AI が読み上げを飛ばせないよう、道具を2つに分ける:
 * live_do は、読み上げる文と印(confirm)を返すだけで、何も変えない。live_yes が、印の物を、読み上げたとおりに行う
 */
import { sql } from "drizzle-orm";
import { pickAnswerTarget } from "../answerTarget";
import { getDb } from "../db";
import { askLine } from "../gist";
import { VOICE_PEN } from "../pen";
import { type ApiQuestion, answerQuestion, questionsForTask } from "../questions";
import { deleteTask, getTask, isReportPending, reviewTask, type Task, ValidationError } from "../tasks";
import type { Done } from "./moves";
import { short } from "./moves";
import { sayText } from "./rules";

export const CONFIRM_WHAT = ["answer", "redo", "delete"] as const;
export type ConfirmWhat = (typeof CONFIRM_WHAT)[number];
export const needsYes = (what: string): what is ConfirmWhat => (CONFIRM_WHAT as readonly string[]).includes(what);

/** 本番に出す許可も、声で受けるか。切り替える時は、人間に聞く */
export const RELEASE_BY_VOICE = false;
/** 本番に出してよいかを聞く質問か */
const asksRelease = (q: ApiQuestion) => q.options.some((o) => /本番|デプロイ|deploy/i.test(o)) || /本番に(?:出|反映|公開)|デプロイ/.test(q.text);

const KEY = "live.ask";
/** 印が効く間(分)と、読み上げにかかる、いちばん短い時間(秒) */
const YES_MIN = 10;
const READ_SEC = 3;
const NO = /いいえ|やめ|待って|だめ|ダメ|違う|ちがう/;

interface Pending {
  token: string;
  at: string;
  talk: string;
  what: ConfirmWhat;
  taskId: string;
  text: string;
  /** 頼んだ時の言葉。秘書の窓に出す */
  said: string;
  /** 読み上げる文 */
  say: string;
}

/** 答える質問。いくつかある時は、選択肢の合う物、無ければ古い方 */
function questionOf(task: Task, text: string): ApiQuestion {
  const open = questionsForTask(task.id)
    .filter((q) => !q.answeredAt)
    .reverse();
  const q = pickAnswerTarget(open, text);
  if (!q) throw new ValidationError("このタスクに、答えを待つ質問はありません");
  if (!RELEASE_BY_VOICE && asksRelease(q)) throw new ValidationError("本番に出してよいかの質問は、声では答えられません。画面で答えるよう伝えてください");
  return q;
}

/** 読み上げる文。できない事は、ここで断る */
function readOut(task: Task, what: ConfirmWhat, text: string): string {
  const name = `「${short(task)}」`;
  if (what === "delete") return `${name}を削除します。コメントと写真も消えて、元に戻せません`;
  if (!text) throw new ValidationError(`${what} は、text に、${what === "answer" ? "質問の答え" : "続けて頼む事"}を書いてください`);
  if (what === "answer") return `${name}の質問「${sayText(askLine(questionOf(task, text).text), 80)}」に、「${text}」と答えます`;
  if (!isReportPending(task)) throw new ValidationError("返事を待つ報告がありません。AI に頼む時は、ask を使ってください");
  return `${name}の報告に、続けて頼みます: ${text}`;
}

/** 書いた文に、声の会話で言った物の印を付ける */
const mark = (since: number) =>
  getDb().run(sql`UPDATE activity_log SET detail = json_set(detail, '$.pen', ${VOICE_PEN}) WHERE id > ${since} AND action = 'comment' AND actor = 'human'`);

function run(task: Task, what: ConfirmWhat, text: string): Done<{ none: true }> {
  const since = getDb().get<{ id: number | null }>(sql`SELECT max(id) AS id FROM activity_log`)?.id ?? 0;
  const undo = { none: true } as const;
  if (what === "delete") {
    deleteTask(task.id, "human");
    return { text: `「${short(task)}」を削除しました`, undo };
  }
  if (what === "answer") answerQuestion(questionOf(task, text).id, text, "human");
  else reviewTask(task.id, "reject", text, "human");
  mark(since);
  return { text: what === "answer" ? `「${short(task)}」の質問に答えました: ${text}` : `「${short(task)}」の報告に、続けて頼みました: ${text}`, undo };
}

/** 1回目。読み上げる文と、印を返す。何も変えない */
export function askYes(task: Task, what: ConfirmWhat, text: string, talk: string, said: string, now: Date): string {
  const say = readOut(task, what, text);
  const p: Pending = { token: `y${now.getTime().toString(36)}`, at: now.toISOString(), talk, what, taskId: task.id, text, said, say };
  getDb().run(sql`INSERT INTO meta (key, value) VALUES (${KEY}, ${JSON.stringify(p)}) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
  return `まだ何も変えていません。次の文を声で読み上げ、人間の答えを待ってください: 「${say}。いいですか?」。「はい」と答えたら、live_yes を confirm「${p.token}」で呼びます。ほかの答えなら、何もしません`;
}

/** 2回目。人間が「はい」と答えた後に、読み上げたとおりの事を行う */
export function runYes(token: string, talk: string, said: string, now: Date): { task: Task; what: ConfirmWhat; said: string; done: Done<{ none: true }> } {
  const db = getDb();
  const raw = db.get<{ value: string }>(sql`SELECT value FROM meta WHERE key = ${KEY}`)?.value;
  const p = raw ? (JSON.parse(raw) as Pending) : null;
  const age = p ? (now.getTime() - Date.parse(p.at)) / 1000 : 0;
  if (!p || p.token !== token || p.talk !== talk || age > YES_MIN * 60) throw new ValidationError("読み上げた物が見つかりません。live_do からやり直してください");
  if (age < READ_SEC) throw new ValidationError("まだ読み上げていません。声で読み上げ、人間の答えを待ってから呼んでください");
  if (NO.test(said)) throw new ValidationError("人間が「はい」と言っていません。何も変えていません");
  const task = getTask(p.taskId);
  // 待っている間に、題名や質問が変わっていたら、読み上げた事と違う物になる
  if (!task || readOut(task, p.what, p.text) !== p.say) throw new ValidationError("読み上げた後に、タスクが変わりました。live_do からやり直してください");
  db.run(sql`DELETE FROM meta WHERE key = ${KEY}`);
  return { task, what: p.what, said: p.said, done: run(task, p.what, p.text) };
}
