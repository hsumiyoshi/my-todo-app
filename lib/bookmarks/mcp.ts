import { z } from "zod";
import type { createMcpHandler } from "mcp-handler";
import { addBookmark, LIMITS, listBookmarks, MENU_MAX, ownsBookmark, PHASES, STATE_STALE_DAYS, updateBookmark } from "./store";

/**
 * ブックマーク(#518)の MCP の道具。どのAIも足せる。読む・直すのは、自分の家族(受付の親と作業用の子たち。#1018)が足した物だけ。
 * 人間が足した物・ほかのAIが足した物は返さない(私用の資料の題名を、ほかのAIに見せない)。消すのは人間だけ。
 * #891: 人間の画面は、AI が作ったページの入口になった。棚ごとにカードで並べ、いつ開くか・いまの状態・最後に直した日を出す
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

const RULES =
  "題名は、開く前に中身が分かる名前にする(例: 構成の図鑑(事業の型と事例))。note には何のページかを、open_when にはいつ開くかを一言で書く。" +
  "人間の画面(ブックマーク)は、AI が作ったページの入口で、棚(shelf)ごとにカードで並ぶ。カードには、いつ開くか・いまの状態(state)と、それを書いた日・最後に直した日(page_updated_on)・関係するタスクが出る。" +
  "ページを直したら、区切りごとに state と page_updated_on を書き直す(古いままだと、人間は開く前に今の物か分からない)。" +
  `state を${STATE_STALE_DAYS}日より長く書き直していないと、カードに「古い」の印が付く。今も同じなら、同じ文で書き直すと日が進む。` +
  "棚の今と、どれを開くかを書いたカードは entrance=true にする(棚の先頭に「入口」の印で出る。入口を替える時は、前の物を false にする)。" +
  "役目を終えたページは phase=shelved にする(画面の下の「しまったページ」に畳まれる。消すのは人間だけ)";

/** 送られた欄だけを渡す(直す時に、送っていない欄を消さない) */
const defined = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

/** #891 で足した欄(足す・直すで同じ) */
const pageFields = {
  open_when: z.string().max(LIMITS.openWhen).optional().describe(`いつ開くか(${LIMITS.openWhen}字まで。例: 町工場の日の前の晩に見る)`),
  state: z.string().max(LIMITS.state).optional().describe(`いまの状態(${LIMITS.state}字まで。例: R1a の注文待ち。見学の記録は 11/28 から足す)。空で消す`),
  phase: z
    .enum(Object.keys(PHASES) as [keyof typeof PHASES, ...(keyof typeof PHASES)[]])
    .optional()
    .describe(`${Object.entries(PHASES).map(([k, l]) => `${k}=${l}`).join(" / ")}。足した時は live`),
  page_updated_on: z.string().optional().describe("ページそのものを最後に直した日 YYYY-MM-DD(この行を直した日ではない)。空で消す"),
  shelf: z.string().max(LIMITS.shelf).optional().describe(`棚(${LIMITS.shelf}字まで)。同じ棚の物は1つの見出しの下に並ぶ。例: ロボット。人間か自分が付けた棚の名前に揃える。空で外す`),
  task_id: z.string().optional().describe("関係するタスク。番号(例: 880)か id。カードから、そのタスクを開ける。complete_task でこのタスクを報告すると、返り値にこのカードが出る。空で外す"),
  entrance: z.boolean().optional().describe("棚の入口(true で棚の先頭に「入口」の印で出す。false で外す)。棚の今と、どれを開くかを書いたカードに付ける"),
  menu: z
    .string()
    .max(LIMITS.menu)
    .optional()
    .describe(`アプリのメニュー(パソコンの左・スマホの「メニュー」)にも出す時の、行の名前(${LIMITS.menu}字まで)。人間が「メニューから開きたい」と頼んだページだけに付ける(${MENU_MAX}つまで)。空で外す`),
};
type PageArgs = { [K in Exclude<keyof typeof pageFields, "entrance">]?: string } & { entrance?: boolean };
const pageInput = (a: PageArgs) => ({ openWhen: a.open_when, state: a.state, phase: a.phase, pageUpdatedOn: a.page_updated_on, shelf: a.shelf, task: a.task_id, entrance: a.entrance, menu: a.menu });

export function registerBookmarkTools(server: McpServer, ctx: Context) {
  server.registerTool(
    "bookmark_list",
    {
      description:
        "ブックマーク(人間がいつでも開ける資料のリンク集・AI が作ったページの入口)のうち、自分の家族が足した物を読む。家族は、受付の親と、その作業用の子たち(親の名前-札)。子からも、親と前の子が足した物が返る。新しく足した順。stateAt は state を最後に書いた時刻。人間が足した物・ほかのAIが足した物は返らない",
      inputSchema: {},
    },
    async () => {
      try {
        // 関係するタスクの題名は付けない(withTask を渡さない)。私用のタスクの題名を、ほかのAIに見せないため
        return ok({ bookmarks: listBookmarks({ owner: ctx.actor() }) });
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "bookmark_add",
    {
      description: `ブックマークに資料のリンクを1件足す。人間の画面の「ブックマーク」(ホームの右上から開く)に並び、タスクが終わった後もいつでも開ける。作った資料(Artifact・ドキュメント・図鑑など)を人間に渡す時に使う。同じ URL が既にあれば足さず existing=true を返す(自分の家族が足した物なら、その1件も返す)。${RULES}`,
      inputSchema: {
        title: z.string().max(LIMITS.title).describe(`題名(${LIMITS.title}字まで)`),
        url: z.string().max(LIMITS.url).describe("リンク(http:// か https:// で始まる URL)"),
        note: z.string().max(LIMITS.note).optional().describe(`何のページかの一言(${LIMITS.note}字まで。任意)`),
        ...pageFields,
      },
    },
    async ({ title, url, note, ...page }) => {
      try {
        const actor = ctx.actor();
        const r = addBookmark(defined({ title, url, note, ...pageInput(page) }), actor);
        if (!r.existing) return ok({ bookmark: r.bookmark });
        // ほかの人が足した物は、あることだけを返す(題名・説明は見せない)
        return ownsBookmark(r.bookmark.createdBy, actor)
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
      description: `ブックマークの1件を直す(送った欄だけ)。自分の家族(受付の親と作業用の子たち)が足した物だけを直せる(id は bookmark_list・bookmark_add の返り値)。子は、親や前の子が足した物も、自分の名前のまま直せる。note・open_when・state などを空にすると、その欄を消す。${RULES}`,
      inputSchema: {
        id: z.number().int(),
        title: z.string().max(LIMITS.title).optional(),
        url: z.string().max(LIMITS.url).optional(),
        note: z.string().max(LIMITS.note).optional(),
        ...pageFields,
      },
    },
    async ({ id, title, url, note, ...page }) => {
      try {
        const actor = ctx.actor();
        return ok({ bookmark: updateBookmark(id, defined({ title, url, note, ...pageInput(page) }), actor, { owner: actor }) });
      } catch (e) {
        return fail(e);
      }
    }
  );
}
