/**
 * 受付のチャット(#1156)の画面に返す形。GET /api/chat と、操作の後の返事が使う
 */
import { monthSpend } from "./cost";
import { chatKeyInfo } from "./settings";
import { chatView } from "./store";
import { CHAT_MODEL, liveTurn } from "./turn";

export function chatState() {
  const live = liveTurn();
  return {
    ...chatView(),
    key: chatKeyInfo(),
    spend: monthSpend(),
    model: CHAT_MODEL,
    /** 返事を書いている最中なら、そこまでの文と、使っている道具 */
    live: live ? { conversationId: live.conversationId, since: live.since, text: live.text, tool: live.tool } : null,
  };
}
export type ChatState = ReturnType<typeof chatState>;
