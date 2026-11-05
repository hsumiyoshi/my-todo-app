import { z } from "zod";
import type { createMcpHandler } from "mcp-handler";
import { addBookmark, LIMITS, listBookmarks, updateBookmark } from "./store";

/**
 * ブックマーク(#518)の MCP の道具。どのAIも足せる。読む・直すのは、自分が足した物だけ。
 * 人間が足した物・ほかのAIが足した物は返さない(私用の資料の題名を、ほかのAIに見せない)。消すのは人間だけ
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

const RULES = "題名は、開く前に中身が分かる名前にする(例: 構成の図鑑(事業の型と事例))。説明には、いつ開く資料かを一言で書く";

/** 送られた欄だけを渡す(直す時に、送っていない欄を消さない) */
const defined = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

export function registerBookmarkTools(server: McpServer, ctx: Context) {
  server.registerTool(
    "bookmark_list",
    {
      description: "ブックマーク(人間がいつでも開ける資料のリンク集)のうち、自分が足した物を読む。新しく足した順。人間が足した物・ほかのAIが足した物は返らない",
      inputSchema: {},
    },
    async () => {
      try {
        return ok({ bookmarks: listBookmarks({ createdBy: ctx.actor() }) });
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "bookmark_add",
    {
      description: `ブックマークに資料のリンクを1件足す。人間の画面の「ブックマーク」(ホームの右上から開く)に並び、タスクが終わった後もいつでも開ける。作った資料(Artifact・ドキュメント・図鑑など)を人間に渡す時に使う。同じ URL が既にあれば足さず existing=true を返す(自分が足した物なら、その1件も返す)。${RULES}`,
      inputSchema: {
        title: z.string().max(LIMITS.title).describe(`題名(${LIMITS.title}字まで)`),
        url: z.string().max(LIMITS.url).describe("リンク(http:// か https:// で始まる URL)"),
        note: z.string().max(LIMITS.note).optional().describe(`一言の説明(${LIMITS.note}字まで。任意)`),
      },
    },
    async ({ title, url, note }) => {
      try {
        const actor = ctx.actor();
        const r = addBookmark(defined({ title, url, note }), actor);
        if (!r.existing) return ok({ bookmark: r.bookmark });
        // ほかの人が足した物は、あることだけを返す(題名・説明は見せない)
        return r.bookmark.createdBy === actor
          ? ok({ existing: true, bookmark: r.bookmark, hint: "直すなら bookmark_update" })
          : ok({ existing: true, id: r.bookmark.id, hint: "同じ URL を、人間かほかのAIが既に足しています。足し直さなくてよい" });
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "bookmark_update",
    {
      description: `ブックマークの1件を直す(送った欄だけ)。自分が足した物だけを直せる(id は bookmark_list・bookmark_add の返り値)。note を空にすると説明を消す。${RULES}`,
      inputSchema: {
        id: z.number().int(),
        title: z.string().max(LIMITS.title).optional(),
        url: z.string().max(LIMITS.url).optional(),
        note: z.string().max(LIMITS.note).optional(),
      },
    },
    async ({ id, title, url, note }) => {
      try {
        const actor = ctx.actor();
        return ok({ bookmark: updateBookmark(id, defined({ title, url, note }), actor, { createdBy: actor }) });
      } catch (e) {
        return fail(e);
      }
    }
  );
}
