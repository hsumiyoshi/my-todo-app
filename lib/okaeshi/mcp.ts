import { z } from "zod";
import type { createMcpHandler } from "mcp-handler";
import { bookForAi, NO_ACCESS } from "./access";
import { addRecord, AMOUNT_MAX, BOOK_LABELS, DIRECTIONS, KINDS, listPeople, listRecords, RETURN_STATES, updateRecord } from "./store";

/**
 * お返し帳(#382)の MCP の道具。my-todo の MCP に、この区画が自分の道具を足す。
 * 読み書きできるのは、プライベートAI(私用)と事業AI(事業)だけで、自分の冊だけを扱う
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

const fields = {
  date: z.string().optional().describe("もらった・した日 YYYY-MM-DD(省略で今日)"),
  person: z.string().describe("誰から・誰へ(60字まで)。同じ人は同じ書き方にする(okaeshi_list の people を見る)"),
  what: z.string().describe("何を(もらった物・してもらったこと・こちらからした物。200字まで)"),
  kind: z.enum(KINDS).optional().describe("種類: item 物 / help 手伝い / celebration お祝い / other ほか(省略で item)"),
  direction: z.enum(DIRECTIONS).optional().describe("received もらった・してもらった(省略時) / given こちらからした"),
  occasion: z.string().optional().describe("きっかけ(例: 引っ越し祝い・紹介の御礼)"),
  return_state: z.enum(RETURN_STATES).optional().describe("お返し: needed 要る(もらった物の省略時) / done 済み / none 要らない"),
  return_what: z.string().optional().describe("返した物(書くとお返しは済みになる)"),
  returned_on: z.string().optional().describe("返した日 YYYY-MM-DD"),
  memo: z.string().optional().describe("メモ(1000字まで)"),
  amount: z.number().int().min(0).max(AMOUNT_MAX).optional().describe("金額の目安(円の数。任意)。お返しの目安に使う"),
};
const RULES =
  "写真やハルキの一言から足す時は、読み取った物だけを書く。金額が分かれば amount に円の数で入れる(分からなければ空のまま)。お返しが要る物は、必要なら my-todo の create_task で「〇〇さんにお礼をする」を起票する";

type Args = { [K in keyof typeof fields]?: unknown };
const toInput = (a: Args) => ({
  date: a.date,
  person: a.person,
  what: a.what,
  kind: a.kind,
  direction: a.direction,
  occasion: a.occasion,
  returnState: a.return_state,
  returnWhat: a.return_what,
  returnedOn: a.returned_on,
  memo: a.memo,
  amount: a.amount,
});
/** 送られた欄だけを渡す(直す時に、送っていない欄を消さない) */
const defined = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

export function registerOkaeshiTools(server: McpServer, ctx: Context) {
  const myBook = () => {
    const actor = ctx.actor();
    const book = bookForAi(actor);
    if (!book) throw new Error(NO_ACCESS);
    return { book, actor };
  };

  server.registerTool(
    "okaeshi_list",
    {
      description: `お返し帳(人にもらった物・してもらったこと・こちらから返した物の記録)を読む。プライベートAIは私用、事業AIは事業の記録だけが返る。新しい順。needs_return=true でお返しが「要る」物だけ、person でその人の記録だけ。people は記録のある人の一覧(もらった数・した数・お返しが要る数)。月に1回、お返しがまだの物を読んでハルキに知らせる時に使う`,
      inputSchema: {
        person: z.string().optional(),
        needs_return: z.boolean().optional(),
        limit: z.number().int().min(1).max(500).optional(),
      },
    },
    async ({ person, needs_return, limit }) => {
      try {
        const { book } = myBook();
        return ok({ book: BOOK_LABELS[book], records: listRecords({ book, person, needsReturn: needs_return, limit }), people: listPeople(book) });
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "okaeshi_add",
    {
      description: `お返し帳に1件足す。冊は呼んだAIで決まる(プライベートAIは私用、事業AIは事業)。${RULES}`,
      inputSchema: fields,
    },
    async (args) => {
      try {
        const { book, actor } = myBook();
        return ok({ record: addRecord(book, defined(toInput(args)), actor, ctx.today()) });
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "okaeshi_update",
    {
      description: `お返し帳の1件を直す(送った欄だけ)。自分の冊の記録だけを直せる。返した時は return_what と returned_on を送る。${RULES}`,
      inputSchema: { id: z.number().int(), ...Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.optional()])) },
    },
    async ({ id, ...args }) => {
      try {
        const { book } = myBook();
        return ok({ record: updateRecord(id, defined(toInput(args as Args)), { book }) });
      } catch (e) {
        return fail(e);
      }
    }
  );
}
