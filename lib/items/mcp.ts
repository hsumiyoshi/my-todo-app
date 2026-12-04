import { z } from "zod";
import type { createMcpHandler } from "mcp-handler";
import { addItem, addMark, CATEGORIES, itemDetail, KINDS, LIMITS, linkTask, listItems, RELATIONS, STATES, updateItem, wakeRested } from "./store";

/**
 * もの・こと・人(#893)の MCP の道具。どの AI も読み書きできる(人間が「どのAIからも読める」と決めた)。
 * 消すのと、週の見直しの選択は、人間が画面で行う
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

const RULES =
  "項目は、人間の暮らしで気にかけ続ける物(人・生き物・習慣・学び・物・決め事など)。人間の画面「もの・こと・人」に分類ごとに並び、" +
  "上に「日付が近い物」と「間が空いている物」が出る。タスクを item_link で項目に結び付けると、最後に関わった日(タスクの作った日・終えた日)と、" +
  "次の日付(開いているタスクの締切か予定日・項目の日付)が自動で動く。題名やタグの決まりで拾う形はやめた(#893。人間が決めた)。" +
  "タスクにしないでやった事は item_mark で日付だけ残す。AI が置いた仮の値には「(仮)」を付ける(人間が直す)。" +
  "週の見直しの選択(動かす・寝かせる・外す・準備する・今回は何もしない)と、項目を消すのは、人間が画面で行う";

const fields = {
  name: z.string().max(LIMITS.name).optional().describe(`名前(${LIMITS.name}字まで)`),
  category: z.string().max(LIMITS.category).optional().describe(`分類。${CATEGORIES.join("・")}(ほかの名前も書ける)`),
  kind: z.string().max(LIMITS.kind).optional().describe(`型。${KINDS.join("・")}(ほかの名前も書ける)`),
  what: z.string().max(LIMITS.what).optional().describe("どういう物"),
  want: z.string().max(LIMITS.want).optional().describe("どうなりたいか"),
  measure: z.string().max(LIMITS.measure).optional().describe("目安(届いたかを確かめられる印。例: 英語で30分話せる)"),
  now: z.string().max(LIMITS.now).optional().describe("今"),
  interval_days: z.number().int().min(0).max(LIMITS.intervalDays).optional().describe("間(どのくらいの間で関わりたいか。日数。0 で外す)。最後に関わった日から間より日が経つと、間が空いている物に出る"),
  relation: z
    .enum(["", ...Object.keys(RELATIONS)] as [string, ...string[]])
    .optional()
    .describe(
      `関わり方(#1092)。${Object.entries(RELATIONS).map(([k, l]) => `${k}=${l}`).join(" / ")}。空文字で外す(外すと、間があれば間をあけて確かめる・日付があれば日付が来たらと読む)。` +
        "人間のカードに印で出る。日々関わるから意識して見る物は daily、決めた間で確かめる物は interval"
    ),
  next_move: z.string().max(LIMITS.nextMove).optional().describe("次の一手"),
  refs: z.array(z.string()).max(LIMITS.refs).optional().describe("資料(URL・パス)。送った並びに置き換える"),
  dates: z
    .array(z.object({ label: z.string(), date: z.string() }))
    .max(LIMITS.dates)
    .optional()
    .describe("記念日・決まった日など。date は YYYY-MM-DD(その日)か MM-DD(毎年)。送った並びに置き換える"),
  fields: z
    .array(z.object({ label: z.string(), value: z.string() }))
    .max(LIMITS.fields)
    .optional()
    .describe("型ごとの行(決まった世話と前回の日・お礼とお返しの残り・次に会う予定・決める人 など)。送った並びに置き換える"),
  plan: z
    .array(z.object({ text: z.string(), task_id: z.string().optional() }))
    .max(LIMITS.plan)
    .optional()
    .describe("計画の段取り(目安までの2〜3個)。送った並びに置き換える。タスクにした段取りは、item_get で読んだ task_id も一緒に送る(送らないと、段取りとタスクの結び付きが外れる)"),
  state: z.enum(Object.keys(STATES) as [keyof typeof STATES, ...(keyof typeof STATES)[]]).optional().describe(`${Object.entries(STATES).map(([k, l]) => `${k}=${l}`).join(" / ")}`),
};
type Args = { [K in keyof typeof fields]?: unknown };
const toInput = (a: Args) =>
  Object.fromEntries(
    Object.entries({
      name: a.name,
      category: a.category,
      kind: a.kind,
      what: a.what,
      want: a.want,
      measure: a.measure,
      now: a.now,
      intervalDays: a.interval_days === 0 ? null : a.interval_days,
      relation: a.relation,
      nextMove: a.next_move,
      refs: a.refs,
      dates: a.dates,
      fields: a.fields,
      plan: (a.plan as { text: string; task_id?: string }[] | undefined)?.map((s) => ({ text: s.text, taskId: s.task_id ?? null })),
      state: a.state,
    }).filter(([, v]) => v !== undefined)
  );

export function registerItemTools(server: McpServer, ctx: Context) {
  server.registerTool(
    "item_list",
    {
      description: `もの・こと・人の項目の一覧を読む。1件ごとに、最後に関わった日(lastTouched)・次の日付(next)・間を何日越えたか(overdueDays)・日付が近いか(soon)・開いている結び付いたタスクの数を返す。${RULES}`,
      inputSchema: {
        category: z.string().optional().describe("分類で絞る"),
        include_dropped: z.boolean().optional().describe("外した物も返す"),
      },
    },
    async ({ category, include_dropped }) => {
      try {
        wakeRested(ctx.today());
        return ok({ items: listItems(ctx.today(), { category, includeDropped: include_dropped }) });
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "item_get",
    {
      description: "もの・こと・人の項目の1件を読む。結び付いたタスク(番号・題名・状態・締切)と、やったの記録(新しい順に30件)も返す",
      inputSchema: { id: z.number().int() },
    },
    async ({ id }) => {
      try {
        wakeRested(ctx.today());
        const d = itemDetail(id, ctx.today());
        return d ? ok(d) : fail(new Error(`項目 ${id} が見つかりません`));
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "item_add",
    {
      description: `もの・こと・人に項目を1件足す。名前が要る。${RULES}`,
      inputSchema: { ...fields, name: z.string().max(LIMITS.name).describe(`名前(${LIMITS.name}字まで)`) },
    },
    async (args) => {
      try {
        return ok({ item: addItem(toInput(args), ctx.actor()) });
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "item_update",
    {
      description: `もの・こと・人の項目の1件を直す(送った欄だけ。文の欄は空で消す)。${RULES}`,
      inputSchema: { id: z.number().int(), ...fields },
    },
    async ({ id, ...args }) => {
      try {
        return ok({ item: updateItem(id, toInput(args), ctx.actor()) });
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "item_link",
    {
      description:
        "タスクを、もの・こと・人の項目に結び付ける(1つのタスクは1つの項目)。item_id を送らないと、結び付きを外す。" +
        "人間の暮らしのタスクを起こしたら、合う項目に結び付ける。一覧を移す時は、今あるタスクを一度だけ結び付ける",
      inputSchema: {
        task_id: z.string().describe("タスクの id か番号(例: 880)"),
        item_id: z.number().int().optional().describe("項目の id。送らないと外す"),
      },
    },
    async ({ task_id, item_id }) => {
      try {
        return ok(linkTask(task_id, item_id ?? null, ctx.actor()));
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "item_mark",
    {
      description: "タスクにしないでやった事(掃除・電話など)を、項目に日付だけ残す。最後に関わった日が動く。人間が「やった」と言った時に使う",
      inputSchema: {
        item_id: z.number().int(),
        date: z.string().optional().describe("やった日 YYYY-MM-DD(省略で今日。先の日付は書けない)"),
        note: z.string().max(LIMITS.note).optional().describe(`ひとこと(${LIMITS.note}字まで。任意)`),
      },
    },
    async ({ item_id, date, note }) => {
      try {
        return ok({ mark: addMark(item_id, { date, note }, ctx.actor(), ctx.today()) });
      } catch (e) {
        return fail(e);
      }
    }
  );
}
