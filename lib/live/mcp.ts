import type { createMcpHandler } from "mcp-handler";
import { z } from "zod";
import { LIVE_WHAT, type LiveInput, liveDo } from "./acts";
import { liveStart, liveTask } from "./list";
import { SUMMARY_LINE, SUMMARY_LINES, type TalkArgs } from "./rules";
import { endTalk, noteStart } from "./talks";

/** 声の会話(#1825)の MCP の道具。Claude アプリの音声モードで人間と話す AI が使う */
type McpServer = Parameters<Parameters<typeof createMcpHandler>[0]>[0];

// 声で待たせないよう、字下げの無い短い形で返す
const ok = (data: unknown) => ({ content: [{ type: "text" as const, text: typeof data === "string" ? data : JSON.stringify(data) }] });
const run = async (fn: () => unknown) => {
  try {
    return ok(fn());
  } catch (err) {
    return { content: [{ type: "text" as const, text: `Error: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
  }
};
const READ = { readOnlyHint: true, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const talk = z.string().describe("live_start が返した talk");
const list = (what: string) => z.array(z.string()).optional().describe(`${what}。1つ${SUMMARY_LINE}字まで・${SUMMARY_LINES}つまで。人間の言葉に近い、短い文で`);

export function registerLiveTools(server: McpServer, ctx: { actor: () => string; writer: () => string }) {
  server.registerTool(
    "live_start",
    {
      title: "声の会話を始める",
      description:
        "人間と声で話している時(Claude アプリの音声モードなど)は、my-todo のほかの道具より先に、必ずこれを1回呼ぶ(#1825)。声で読むための短い一覧(今日やる・締切が今日か過ぎた物・答え待ちの数)と、声で話す時の決まり(rules)を返す。決まりは、会話の終わりまで守る。「今日のタスクは?」「締切は?」には、list_tasks でなく、この一覧で答える。声の会話でない時は使わない",
      inputSchema: {},
      annotations: READ,
    },
    () =>
      run(() => {
        noteStart(ctx.actor());
        return liveStart();
      })
  );

  server.registerTool(
    "live_task",
    {
      title: "タスク1件を短く読む",
      description: "声の会話の間に、タスク1件の事を聞かれた時に使う(#1825)。get_task や get_briefing の代わりの、短い版。何のためか・説明の頭・手順・待っている質問・最後の報告の頭だけを返す",
      inputSchema: { seq: z.number().int().positive().describe("タスクの番号(live_start の seq)") },
      annotations: READ,
    },
    ({ seq }: { seq: number }) => run(() => liveTask(seq))
  );

  server.registerTool(
    "live_do",
    {
      title: "声で頼まれた事を当てる",
      description:
        "声の会話の間に、人間が声で頼んだか「はい」と答えた時だけ使う(#1825)。today_on=今日やるに入れる / today_off=今日やるから外す / memo=自分用のメモを足す(AI には届かない) / time=やる日と時刻を決める / card=新しいタスクの案を、秘書の窓に出す(人間が画面で押すとタスクになる)。変えた事は秘書の窓に出て、人間が1回で戻せる。人間が頼んでいないのに使わない。ほかの事(完了・削除・担当・締切・AI への頼み・質問への答え)は、声では決めない",
      inputSchema: {
        talk,
        what: z.enum(LIVE_WHAT),
        seq: z.number().int().positive().optional().describe("タスクの番号。card には要らない"),
        text: z.string().optional().describe("memo はメモの文、time は「2026-01-05 15:00」か「2026-01-05 15:00-16:00」、card はタスクの題名(動詞で終える)。today_on と today_off には要らない"),
        said: z.string().describe("人間が言った言葉。頼まれた所だけを、そのまま書く。人間の画面に出る"),
      },
      annotations: WRITE,
    },
    (input: LiveInput) => run(() => liveDo(input, ctx.writer()))
  );

  server.registerTool(
    "live_end",
    {
      title: "声の会話のまとめを残す",
      description:
        "声の会話の終わりに1回使う(#1825)。決まった事・思いつき・次の一歩を、秘書の窓に残す。無い欄は省く。話した言葉の全文・お金の額・病名・家族の細かい事は書かない。呼んだ後、声では一言で締める",
      inputSchema: { talk, decided: list("決まった事"), ideas: list("思いつき(まだ決めていない事)"), next: list("次の一歩") },
      annotations: { ...WRITE, idempotentHint: true },
    },
    ({ talk: key, ...rest }: TalkArgs) => run(() => endTalk(key, ctx.writer(), rest))
  );
}
