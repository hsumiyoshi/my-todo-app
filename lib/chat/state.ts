/**
 * 受付のチャット(#1156)の画面に返す形。GET /api/chat と、操作の後の返事が使う
 */
import { monthSpend } from "./cost";
import { chatKeyInfo } from "./settings";
import { listSkills, SKILL_MAX, SKILL_NAME_MAX, SKILL_STEPS_MAX } from "./skills";
import { chatView } from "./store";
import { CHAT_MODEL, liveTurn } from "./turn";
import { JUDGE_ANSWER_MAX } from "./chief";
import { ASK_LIMITS, listOpenAsks } from "../clone/asks";

export function chatState() {
  const live = liveTurn();
  return {
    ...chatView(),
    key: chatKeyInfo(),
    spend: monthSpend(),
    model: CHAT_MODEL,
    /** 登録した頼み(#1225)。書く欄の上のボタンと「頼み」の欄に出す */
    skills: listSkills().map((s) => ({ id: s.id, name: s.name, steps: s.steps })),
    skillLimits: { name: SKILL_NAME_MAX, steps: SKILL_STEPS_MAX, max: SKILL_MAX },
    /** 秘書長(#1336): 答えていない秘書長からの質問(窓の上に出す)と、答えの長さの上限 */
    chief: { asks: listOpenAsks(), limits: { askAnswer: ASK_LIMITS.answer, judgeAnswer: JUDGE_ANSWER_MAX } },
    /** 返事を書いている最中なら、そこまでの文と、使っている道具 */
    live: live ? { conversationId: live.conversationId, since: live.since, text: live.text, tool: live.tool } : null,
  };
}
export type ChatState = ReturnType<typeof chatState>;
