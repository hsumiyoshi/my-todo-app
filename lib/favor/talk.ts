/**
 * 会話の中の頼み事(#1826)。人間が「今の会話から拾って」と合図した時だけ、聞き取りの会話の、合図の前後の短い間を読む。
 *
 * 合図は2つある。どちらも、設定(talkOn)を入れている間だけ効く
 * - ホーム画面かロック画面の写しが届いた(lib/favor/sort.ts。横のボタンを、チャットを開かずに押した時)
 * - 録音の道具(Omi)のボタンで、会話を終えた(noteOmiEnd)。
 *   静かになって自然に区切れた会話は、区切りを待つ分だけ届くのが遅い。話し終わりから届くまでの短さで見分ける
 *
 * 会話の文は、こちらには写さない。読んだ秘書が書き写した、頼まれた文だけを残す(sort.ts)
 */
import { sql } from "drizzle-orm";
import { hasSecret } from "../clone/chiefRules";
import { getVoiceDb } from "../voice/db";
import { parseOmiConversation } from "../voice/omiConversation";
import { addCue, noteTalkEnd, talkOn, TALK_AFTER_SEC, TALK_BEFORE_SEC } from "./store";

/** 話し終わりから届くまでが、これより短ければ、人間がボタンで終えたと見る(秒)。自然な区切りは、無音を120秒待ってから届く */
export const PRESS_GAP_SEC = 100;
/** 合図の後の文が届き終わるのを待つ間(秒)。文字起こしは、話してから数秒で届く */
const SETTLE_SEC = 5;
/** 読む文の数の上限。5分で話せる量より多い */
const MAX_LINES = 400;

/** 合図の分を読み始める時刻(ミリ秒)。後の30秒を聞き終えてから読む */
export const cueReadyMs = (at: string): number => Date.parse(at) + (TALK_AFTER_SEC + SETTLE_SEC) * 1000;

export interface TalkLine {
  at: string;
  /** 録音の道具の持ち主(人間)の声と見た文 */
  me: boolean;
  text: string;
}

/** 合図の前5分・後30秒の文(古い順)。番号や鍵らしき物のある文は、読まない */
export function talkLines(at: string): TalkLine[] {
  const t = Date.parse(at);
  const [from, to] = [t - TALK_BEFORE_SEC * 1000, t + TALK_AFTER_SEC * 1000].map((ms) => new Date(ms).toISOString());
  return getVoiceDb()
    .all<{ received_at: string; is_user: number; text: string }>(
      sql`SELECT received_at, is_user, text FROM voice_segments WHERE received_at BETWEEN ${from} AND ${to} ORDER BY received_at DESC, id DESC LIMIT ${MAX_LINES}`
    )
    .reverse()
    .filter((r) => !hasSecret(r.text))
    .map((r) => ({ at: r.received_at, me: !!r.is_user, text: r.text }));
}

/**
 * 録音の道具から、会話の丸ごとが届いた時に呼ぶ(app/api/voice/omi)。戻り値は、合図として受けたか。
 * 届くまでの秒は、設定が切れている間も残す。人間が、入れる前に「ボタンで終えたと見分けられるか」を確かめるため。会話の中身は残さない
 */
export function noteOmiEnd(body: unknown, now = new Date()): boolean {
  const c = parseOmiConversation(body, now);
  if ("error" in c || !(body as { finished_at?: unknown }).finished_at) return false;
  const gapSec = Math.round((now.getTime() - Date.parse(c.finishedAt)) / 1000);
  const cue = gapSec >= -SETTLE_SEC && gapSec < PRESS_GAP_SEC;
  noteTalkEnd({ at: now.toISOString(), gapSec, cue });
  return cue && talkOn() && addCue(new Date(c.finishedAt));
}
