import { z } from "zod";
import type { createMcpHandler } from "mcp-handler";
import { anonymousWriteError } from "../auth";
import { suggestionContext } from "./context";
import { addSuggestions, listOpenSuggestions } from "./store";
import { MAX_LEN } from "./model";

/**
 * AIのおすすめ(#401)の MCP の道具。AIが材料を読み、リマインドと提案を出す。答えるのは人間の画面だけ
 */

type McpServer = Parameters<Parameters<typeof createMcpHandler>[0]>[0];

interface Context {
  actor: () => string;
  today: () => string;
}

const ok = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] });
const fail = (err: unknown) => ({
  content: [{ type: "text" as const, text: `Error: ${err instanceof Error ? err.message : String(err)}` }],
  isError: true,
});

export function registerSuggestTools(server: McpServer, ctx: Context) {
  server.registerTool(
    "get_suggestion_context",
    {
      description:
        "AIのおすすめ(#401)を選ぶ材料を読む(読むだけ)。candidates: リマインドの候補(人間担当の今あるタスクと、候補にした理由 why)。repeated: 2回以上済ませ、いつもの間隔を過ぎた物。lastYear: 去年の今ごろに済ませた物。recent: 30日のおすすめと人間の答え。rules に選び方がある。読んだら add_suggestions で出す。open は今画面に出ている答え待ちの数",
      inputSchema: {},
    },
    async () => {
      try {
        return ok({ ...suggestionContext(ctx.today()), open: listOpenSuggestions().length });
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "add_suggestions",
    {
      description: `AIのおすすめ(#401)を1組出す。リマインド(kind=remind、task_id 必須)は3件まで、提案(kind=new、title 必須)は2件まで。reason(なぜ今か、${MAX_LEN.reason}字まで)は必須、step(15分でできる最初の一歩、${MAX_LEN.step}字まで)は任意。出すと、答えていない前の組は画面から下がる。人間が「要らない」と答えた物はしばらく出せない。通知は my-todo が、人間がいつもアプリを開く時刻に送る`,
      inputSchema: {
        items: z
          .array(
            z.object({
              kind: z.enum(["remind", "new"]),
              task_id: z.string().optional().describe("リマインドの対象(get_suggestion_context の candidates の id)"),
              title: z.string().optional().describe(`提案の題名(${MAX_LEN.title}字まで。タスクになった時の題名)`),
              reason: z.string(),
              step: z.string().optional(),
            })
          )
          .min(1)
          .max(5),
      },
    },
    async ({ items }) => {
      try {
        const actor = ctx.actor();
        const anonymous = anonymousWriteError(actor);
        if (anonymous) throw new Error(anonymous);
        return ok({ suggestions: addSuggestions(items, actor, ctx.today()) });
      } catch (e) {
        return fail(e);
      }
    }
  );
}
