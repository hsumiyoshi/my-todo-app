import { z } from "zod";
import type { createMcpHandler } from "mcp-handler";
import { FATE_LABELS, PATH_LIMITS as L } from "./pathRules";
import { getPath, pathsOfTask, writePath, type PathWrite } from "./paths";

/** 道筋(#1757)の MCP の道具。書くのは担当の AI。人間は画面(/paths/番号)で読む */
type McpServer = Parameters<Parameters<typeof createMcpHandler>[0]>[0];

const ok = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] });
const fail = (err: unknown) => ({
  content: [{ type: "text" as const, text: `Error: ${err instanceof Error ? err.message : String(err)}` }],
  isError: true,
});

const idea = z.object({
  fate: z.string().describe(Object.entries(FATE_LABELS).map(([k, v]) => `${k}=${v}`).join(" / ")),
  name: z.string().describe(`案の名前(${L.name}字まで)。AI が作った呼び名でなく、ふつうの言葉で`),
  what: z.string().describe(`何の事か(${L.whatMin}〜${L.what}字)。その案を忘れた人が読んで、中身を思い浮かべられる文`),
  why: z.string().optional().describe(`選んだ訳・やめた訳・今どうなっているか(${L.why}字まで)。記録に無ければ、書かない(画面が「訳は残っていません」と出す)。推し量って作らない`),
  back: z.string().optional().describe(`fate が rest の時だけ。いつ・何があったら戻すか(${L.back}字まで)`),
});
const step = z.object({
  no: z.number().int().optional().describe("書き直す区切りの番号。無ければ、終わりに足す"),
  line: z.string().describe(`「30秒で読む」の1行(${L.line}字まで)。上から順に読むと、話の流れになる言葉`),
  ask: z.string().describe(`その時の問い(${L.ask}字まで)。例「どの壁に置くか」`),
  from: z.string().describe("始まった日 YYYY-MM-DD"),
  to: z.string().optional().describe("終わった日 YYYY-MM-DD(同じ日なら要らない)"),
  story: z.array(z.string()).describe(`何に困っていたか。1つが1段落(${L.story}字まで)・${L.stories}つまで`),
  ideas: z.array(idea).optional().describe(`考えた案(${L.ideas}件まで)。やめた案も残す`),
  decided: z.string().optional().describe(`決めた事(${L.decided}字まで)`),
  next: z.string().optional().describe(`だから、次は(${L.next}字まで)。次の区切りの問いへつながる文`),
  tasks: z.array(z.union([z.number(), z.string()])).describe(`元のタスクの番号(${L.seqs}件まで)`),
  said: z
    .array(z.object({ task: z.union([z.number(), z.string()]), text: z.string() }))
    .optional()
    .describe(`その時の人間の言葉(${L.said}つまで)。タスクの記録のとおりに写す(途中を省く時は「…」)。記録に無い言葉は断る`),
  aside: z
    .object({ title: z.string(), story: z.string(), ideas: z.array(idea).optional() })
    .optional()
    .describe("同じころの別の話。畳んで出す"),
});

const HOW =
  "人間は、これを読んで「なぜ今これをやっているか」を思い出す。短い言葉を並べただけの物は、何の事か分からず使えなかった。" +
  "守る事: (1) 初めて読む人にも分かる、短い文で書く (2) 出てくる物には必ず「何の事か」を付ける (3) 記録に無い訳を作らない (4) 話の区切りは、問いが変わった所で分ける。返事1つごとに分けない。";

export function registerPathTools(server: McpServer, ctx: { writer: () => string }) {
  server.registerTool(
    "get_path",
    {
      description:
        "道筋(#1757)を読む。目的から今までの考えの流れを、話の区切り(何に困っていたか → 考えた案と訳 → 決めた事 → だから次は)で並べた話。やめた案と訳も残っているので、同じ検討をやり直す前に読む。path(道筋の番号)か task(タスクの番号)のどちらかを渡す",
      inputSchema: { path: z.number().int().optional(), task: z.union([z.number(), z.string()]).optional() },
    },
    async ({ path, task }) => {
      try {
        if (path !== undefined) {
          const p = getPath(path);
          return p ? ok({ path: p }) : fail(new Error(`道筋 ${path} がありません`));
        }
        const seq = Number(String(task ?? "").replace(/^#/, ""));
        if (!Number.isInteger(seq) || seq <= 0) return fail(new Error("path か task の番号を渡してください"));
        return ok({ paths: pathsOfTask(seq).map((l) => getPath(l.id)) });
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "write_path",
    {
      description:
        `道筋(#1757)を書く・足す。${HOW}` +
        "新しく作る時は path を付けず、title・purpose・steps を渡す。人間の答えで話が進んだら、path と、足す区切り(steps に1つ)と、この先(ahead)を渡す。" +
        "答えを見たが足す区切りが無い時は、path だけを渡す(見直した印になり、start_session の paths から消える)。" +
        "前の区切りは、間違いを直す時と、人間に「分からない」と言われた時だけ書き直す(no を付ける)。後から決まった事で、前の区切りの案の fate を変えない(その時どう考えたかを残す)",
      inputSchema: {
        path: z.number().int().optional().describe("直す道筋の番号。無ければ、新しく作る"),
        title: z.string().optional().describe(`題名(${L.title}字まで)。例「なぜ今、浅い棚を2つから選んでいるのか」`),
        purpose: z.string().optional().describe(`この話の目的(${L.purpose}字まで)。画面の一番上に出る`),
        steps: z.array(step).optional().describe(`話の区切り。全部で${L.steps}個まで。古い順`),
        drop: z.array(z.number().int()).optional().describe("消す区切りの番号(重なった区切りをまとめた時)"),
        ahead: z
          .array(z.object({ when: z.string(), what: z.string(), detail: z.string().optional() }))
          .optional()
          .describe(`この先(${L.ahead}つまで)。when はいつ・だれが(${L.aheadWhen}字まで)、what は何をする(${L.aheadWhat}字まで)、detail は説明(${L.aheadDetail}字まで)。渡すと、全部を置き換える。済んだら [] を渡す`),
      },
    },
    async (args) => {
      try {
        const p = writePath(args as PathWrite, ctx.writer());
        return ok({ path: p.id, steps: p.steps.length, waiting: p.waiting, url: `/paths/${p.id}`, note: "人間は、頭の地図とタスクの詳細から開けます" });
      } catch (e) {
        return fail(e);
      }
    }
  );
}
