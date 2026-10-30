import { z } from "zod";
import type { createMcpHandler } from "mcp-handler";
import { canReadVoice, NO_VOICE_ACCESS } from "./access";
import { markProcessed, pendingConversations } from "./store";
import { MAX_LEN } from "./model";

/**
 * 聞き取り(#398)の MCP の道具。区切れた会話の全文を読み、要約を残す。
 * 読めるのは名指しのAIだけ(lib/voice/access.ts)。やることの起票は create_task、お返しは okaeshi_add を使う
 */

type McpServer = Parameters<Parameters<typeof createMcpHandler>[0]>[0];

interface Context {
  actor: () => string;
}

const ok = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] });
const fail = (err: unknown) => ({
  content: [{ type: "text" as const, text: `Error: ${err instanceof Error ? err.message : String(err)}` }],
  isError: true,
});

export function registerVoiceTools(server: McpServer, ctx: Context) {
  const allowed = () => {
    const actor = ctx.actor();
    if (!canReadVoice(actor)) throw new Error(NO_VOICE_ACCESS);
    return actor;
  };

  server.registerTool(
    "voice_pending",
    {
      description:
        "聞き取り(#398)で、区切れてまだ要約していない会話を古い順に読む。segments は話した順の文で、is_user=true が人間本人の声。読んだら、やることは create_task(既定は Inbox・担当は人間)、もらった物・してもらったことは okaeshi_add で残し、最後に voice_done で要約を残す。金額・番号・パスワードはタスクに書き写さない",
      inputSchema: { limit: z.number().int().min(1).max(20).optional() },
    },
    async ({ limit }) => {
      try {
        allowed();
        return ok({ conversations: pendingConversations(limit ?? 5) });
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "voice_done",
    {
      description: `聞き取りの会話1件に、題名(${MAX_LEN.title}字まで)・要約(${MAX_LEN.summary}字まで)・起票したタスクのID(task_ids、任意)を残し、要約済みにする。人間は my-todo の聞き取りの画面で要約と全文を読む`,
      inputSchema: {
        id: z.number().int(),
        title: z.string(),
        summary: z.string(),
        task_ids: z.array(z.string()).max(20).optional(),
      },
    },
    async ({ id, title, summary, task_ids }) => {
      try {
        const actor = allowed();
        return ok({ conversation: markProcessed(id, { title, summary, task_ids }, actor) });
      } catch (e) {
        return fail(e);
      }
    }
  );
}
