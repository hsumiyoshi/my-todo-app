/**
 * 秘書の窓(#1156・#1371)の画面に返す形。GET /api/chat と、操作の後の返事が使う
 */
import { monthSpend } from "./cost";
import { chatKeyInfo, secretaryName } from "./settings";
import { listSkills, SKILL_MAX, SKILL_NAME_MAX, SKILL_STEPS_MAX } from "./skills";
import { chatView } from "./store";
import { CHAT_MODEL, liveTurn } from "./turn";
import { JUDGE_ANSWER_MAX } from "./chief";
import { ASK_LIMITS } from "../clone/asks";
import { asksBox } from "../clone/run";
import { speechSpend } from "../speech/cost";
import { speechKeyInfo } from "../speech/settings";
import { withRefTitles } from "../taskRefTitles";

export function chatState(now = new Date()) {
  const live = liveTurn();
  const box = asksBox(now);
  return {
    ...chatView(),
    /** 秘書の呼び名(#1371)。窓の題と、返事の主の名前に出す */
    name: secretaryName(),
    key: chatKeyInfo(),
    spend: monthSpend(now),
    /** 声で話す(#1825)ための OpenAI の鍵の有無と、今月の費用 */
    speech: { key: speechKeyInfo(), spend: speechSpend(now) },
    model: CHAT_MODEL,
    /** 登録した頼み(#1225)。書く欄の上のボタンと「頼み」の欄に出す */
    skills: listSkills().map((s) => ({ id: s.id, name: s.name, steps: s.steps })),
    skillLimits: { name: SKILL_NAME_MAX, steps: SKILL_STEPS_MAX, max: SKILL_MAX },
    /**
     * 秘書からの質問(#1336・#1371): 窓の上に出す質問(1つずつ)と、欄の様子(今日はここまで・考えている・今はこれで十分・費用で止めている)、
     * 答えの長さの上限。質問の文の中のタスクの番号には、題名と ID を添える(refs。#1429)
     */
    chief: {
      asks: withRefTitles(box.asks),
      box: { stoppedToday: box.stoppedToday, thinking: box.thinking, done: box.done, stop: box.stop },
      limits: { askAnswer: ASK_LIMITS.answer, judgeAnswer: JUDGE_ANSWER_MAX },
    },
    /** 返事を書いている最中なら、そこまでの文と、使っている道具 */
    live: live ? { conversationId: live.conversationId, since: live.since, text: live.text, tool: live.tool } : null,
  };
}
export type ChatState = ReturnType<typeof chatState>;
