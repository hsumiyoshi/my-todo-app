import type { createMcpHandler } from "mcp-handler";
import { z } from "zod";
import { ABOUT_HOW } from "./app";
import { LIVE_WHAT, type LiveInput, liveDo } from "./acts";
import { liveStart, liveTask } from "./list";
import { ABOUT_PIECE, SUMMARY_LINE, SUMMARY_LINES, type TalkArgs } from "./rules";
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
        const now = new Date();
        noteStart(ctx.actor(), now);
        return liveStart(now);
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
        "声の会話の間に、人間が声で頼んだか「はい」と答えた時だけ使う(#1825)。today_on=今日やるに入れる / today_off=今日やるから外す / memo=自分用のメモを足す(AI には届かない) / time=やる日か、日と時刻を決める(AI の担当のタスクも、報告が済んで人間を待つ物も変えられる) / card=新しいタスクの案を、秘書の窓に出す(人間が画面で押すとタスクになる)。変えた事は秘書の窓に出て、人間が1回で戻せる。人間が頼んでいないのに使わない。ほかの事(完了・削除・担当・締切・AI への頼み・質問への答え)は、声では決めない",
      inputSchema: {
        talk,
        what: z.enum(LIVE_WHAT),
        seq: z.number().int().positive().optional().describe("タスクの番号。card には要らない"),
        text: z.string().optional().describe("memo はメモの文、time は日だけの「2027-01-05」か、時刻も付けた「2027-01-05 15:00」「2027-01-05 15:00-16:00」(年は live_start の now から数える)、card はタスクの題名(動詞で終える)。today_on と today_off には要らない"),
        said: z.string().describe("人間が言った言葉。頼まれた所だけを、そのまま書く。人間の画面に出る"),
      },
      annotations: WRITE,
    },
    (input: LiveInput) => run(() => liveDo(input, ctx.writer()))
  );

  server.registerTool(
    "live_end",
    {
      title: "話の要約を秘書に渡す",
      description: `声で話した事の要約を、my-todo の秘書に渡す(#1825。人間が決めた)。話題が一段落するたびと、話の終わりに呼ぶ(会話が急に切れても、そこまでが残るように)。about に、${ABOUT_HOW}。1回${ABOUT_PIECE}字まで。はっきり決まった事・思いつき・次の一歩は、それぞれの欄にも書く。無い欄は省く。パスワードと番号は書かない。渡す事は、声に出さない。文字の会話で「ここまでの話を秘書に渡して」と頼まれた時も、この道具で渡す`,
      inputSchema: {
        about: z.string().optional().describe("話の要約。1行に1つの話題"),
        decided: list("決まった事"),
        ideas: list("思いつき(まだ決めていない事)"),
        next: list("次の一歩"),
        talk: talk.optional().describe("live_start が返した talk。無ければ省く"),
      },
      annotations: { ...WRITE, idempotentHint: true },
    },
    (input: TalkArgs) => run(() => endTalk(input, ctx.writer()))
  );
}
