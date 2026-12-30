import type { createMcpHandler } from "mcp-handler";
import { z } from "zod";
import { ABOUT_HOW } from "./app";
import { LIVE_WHAT, type LiveInput, liveDo, liveYes, type YesInput } from "./acts";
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
        "人間と声で話している時(Claude アプリの音声モードなど)は、my-todo のほかの道具より先に、必ずこれを1回呼ぶ(#1825)。声で読むための短い一覧(今日の物を、締切を過ぎた物から急ぐ順に・答え待ちの数・「声で話す」の印の付いた質問と報告)と、声で話す時の決まり(rules)を返す。決まりは、会話の終わりまで守る。「今日のタスクは?」「締切は?」には、list_tasks でなく、この一覧で答える。返事を待つ質問と報告の一覧は、list_tasks の view=replies。声の会話でない時は使わない",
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
      description: "声の会話の間に、タスク1件の事を聞かれた時に使う(#1825)。get_task や get_briefing の代わりの、短い版。何のためか・説明の頭・手順・最後の報告の頭と、答えを待つ質問・報告の決める事(選択肢・背景・勧め)だけを返す。AI の質問や報告に答える前に、必ず使う",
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
        "声の会話の間に、人間が声で頼んだ事を、画面で押したのと同じに行う(#1825・#1846。人間が決めた)。AI の担当のタスクも、報告が済んで人間を待つ物も変えられる。【すぐ行う物】はっきり頼まれたら、確かめ直さずに行い、返った文の変わった所を短く読み返す。秘書の窓に出て、人間が1回で戻せる: today_on=今日やるに入れる / today_off=今日やるから外す / order=今日やるの順番を付ける(seqs の順に1番から。今日やるに無い物も入る) / memo=自分用のメモを足す(AI には届かない) / time=やる日か、日と時刻を決める / due=締切だけを変える・外す(予定日は動かない) / done=完了にする(AI の報告が返事を待つ物は、報告を「完了にする」) / archive=やらない事にして片付ける / add=新しいタスクを作る / assign=担当を変える / ask=AI に頼む(作業や質問。その AI に届く) / voice_on=返事を待つ質問か報告に「声で話す」の印を付ける(後で声でまとめて話す) / voice_off=その印を外す / answer=AI の質問か、報告の決める事に答える(#1859。画面で選択肢を押したのと同じ。人間がはっきり選んだ時だけ。迷っている間は使わない) / redo=AI の報告に、続けて頼む(選択肢に無い答えも、人間の言葉のまま送れる)。【読み上げてから行う物】delete=タスクを消す。それと、お金・外への送信・公開・本番・削除などにつながる answer と redo。元に戻せないので、ここでは何も変えず、読み上げる文を返す。人間が「はい」と答えたら、live_yes を呼ぶ。【案だけ】card=まだ決めていない思いつきを、秘書の窓に案として出す(人間が押すとタスクになる)。「〜しようかな」は頼みではない。行わずに「やっておく?」と聞く。人間が頼んでいない事には使わない",
      inputSchema: {
        talk,
        what: z.enum(LIVE_WHAT),
        seq: z.number().int().positive().optional().describe("タスクの番号。add・order・card には要らない"),
        seqs: z.array(z.number().int().positive()).optional().describe("order の時だけ。タスクの番号を、やる順に並べる。書かなかった物は、今の順のまま後ろに続く"),
        text: z.string().optional().describe("memo はメモの文、time は日だけの「2027-01-05」か、時刻も付けた「2027-01-05 15:00」「2027-01-05 15:00-16:00」(年は live_start の now から数える)、due は締切の日「2027-01-05」か「なし」、add は1行目が題名(動詞で終える)・2行目からが説明、ask と redo は頼む事、answer は質問の答え(1行目に選んだ選択肢を、その文のまま。2行目からは「ここは変えて」などの条件を、人間の言葉のまま。選択肢に無い答えは、言葉のまま)、card はタスクの題名"),
        picks: z.array(z.string()).optional().describe("報告の決める事(live_task の decide)に answer で答える時だけ。decide の順に、選んだ選択肢の文を並べる。まだ決めない物は「あとで」。条件や一言は text に書く"),
        to: z.string().optional().describe("assign・add・ask の時だけ。相手の AI の呼び名(例「開発AI」)か、人間なら human。ask で省くと、そのタスクの AI に届く"),
        said: z.string().describe("人間が言った言葉。頼まれた所だけを、そのまま書く。人間の画面に出る"),
      },
      annotations: WRITE,
    },
    (input: LiveInput) => run(() => liveDo(input, ctx.writer()))
  );

  server.registerTool(
    "live_yes",
    {
      title: "「はい」の後に、戻せない事を行う",
      description:
        "声の会話の間に、live_do が返した文を読み上げ、人間が「はい」と答えた後だけ使う(#1846。人間が決めた)。読み上げたとおりの事(削除と、戻せない事につながる答え)を行う。人間が答える前・「いいえ」や、あいまいな答えの時は、呼ばない",
      inputSchema: {
        talk,
        confirm: z.string().describe("live_do が返した印"),
        said: z.string().describe("人間が答えた言葉。そのまま書く"),
      },
      annotations: { ...WRITE, destructiveHint: true },
    },
    (input: YesInput) => run(() => liveYes(input, ctx.writer()))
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
