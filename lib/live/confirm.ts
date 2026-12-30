/**
 * 声で頼まれた事のうち、読み上げてから行う物(#1846・#1859。人間が決めた): 削除と、戻せない事につながる返事
 * (お金・外への送信・公開・本番など。本番に出してよいかの質問も、この形で答えられる)。
 * 中身を読み上げ、人間が「はい」と答えてから行う。話し相手の AI が読み上げを飛ばせないよう、道具を2つに分ける:
 * live_do は、読み上げる文と印(confirm)を返すだけで、何も変えない。live_yes が、印の物を、読み上げたとおりに行う
 */
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { deleteTask, getTask, type Task, ValidationError } from "../tasks";
import type { Done } from "./moves";
import { short } from "./moves";
import { planReply, type ReplyInput, type Sent } from "./reply";

/** 読み上げる事がある物。返事(answer・redo)は、中身で決まる */
export const CONFIRM_WHAT = ["answer", "redo", "delete"] as const;
export type ConfirmWhat = (typeof CONFIRM_WHAT)[number];

const KEY = "live.ask";
/** 印が効く間(分)と、読み上げにかかる、いちばん短い時間(秒) */
const YES_MIN = 10;
const READ_SEC = 3;
const NO = /いいえ|やめ|待って|だめ|ダメ|違う|ちがう/;

interface Pending extends ReplyInput {
  token: string;
  at: string;
  talk: string;
  what: ConfirmWhat;
  taskId: string;
  /** 頼んだ時の言葉。秘書の窓に出す */
  said: string;
  /** 読み上げる文 */
  say: string;
}
type Hit = Done<Sent | { none: true }>;

/** 読み上げる文と、行う事。できない事は、ここで断る */
function planOf(task: Task, what: ConfirmWhat, input: ReplyInput): { say: string; send: () => Hit } {
  if (what !== "delete") return planReply(task, what, input);
  return {
    say: `「${short(task)}」を削除します。コメントと写真も消えて、元に戻せません`,
    send: () => {
      deleteTask(task.id, "human");
      return { text: `「${short(task)}」を削除しました`, undo: { none: true } };
    },
  };
}

/** 1回目。読み上げる文と、印を返す。何も変えない */
export function askYes(task: Task, what: ConfirmWhat, { text, picks }: ReplyInput, talk: string, said: string, now: Date): string {
  const { say } = planOf(task, what, { text, picks });
  const p: Pending = { token: `y${now.getTime().toString(36)}`, at: now.toISOString(), talk, what, taskId: task.id, text, picks, said, say };
  getDb().run(sql`INSERT INTO meta (key, value) VALUES (${KEY}, ${JSON.stringify(p)}) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
  return `まだ何も変えていません。次の文を声で読み上げ、人間の答えを待ってください: 「${say}。いいですか?」。「はい」と答えたら、live_yes を confirm「${p.token}」で呼びます。ほかの答えなら、何もしません`;
}

/** 2回目。人間が「はい」と答えた後に、読み上げたとおりの事を行う */
export function runYes(token: string, talk: string, said: string, now: Date): { task: Task; what: ConfirmWhat; said: string; done: Hit } {
  const db = getDb();
  const raw = db.get<{ value: string }>(sql`SELECT value FROM meta WHERE key = ${KEY}`)?.value;
  const p = raw ? (JSON.parse(raw) as Pending) : null;
  const age = p ? (now.getTime() - Date.parse(p.at)) / 1000 : 0;
  if (!p || p.token !== token || p.talk !== talk || age > YES_MIN * 60) throw new ValidationError("読み上げた物が見つかりません。live_do からやり直してください");
  if (age < READ_SEC) throw new ValidationError("まだ読み上げていません。声で読み上げ、人間の答えを待ってから呼んでください");
  if (NO.test(said)) throw new ValidationError("人間が「はい」と言っていません。何も変えていません");
  const task = getTask(p.taskId);
  const plan = task && planOf(task, p.what, p);
  // 待っている間に、題名や質問が変わっていたら、読み上げた事と違う物になる
  if (!plan || plan.say !== p.say) throw new ValidationError("読み上げた後に、タスクが変わりました。live_do からやり直してください");
  db.run(sql`DELETE FROM meta WHERE key = ${KEY}`);
  return { task, what: p.what, said: p.said, done: plan.send() };
}
