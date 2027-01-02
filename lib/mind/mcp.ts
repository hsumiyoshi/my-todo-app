import type { createMcpHandler } from "mcp-handler";
import { z } from "zod";
import { ValidationError } from "../tasks";
import { canUseMind, NO_ACCESS } from "./access";
import { DO, type Op } from "./draft";
import { ASK_FROM, editMap, MAX_OPS, SAID_MAX } from "./edit";
import { KIND_NAMES } from "./model";
import { ASK_NAMES } from "./places";
import { LIMIT_MAX, listMindMaps, type ReadInput, readMap } from "./read";
import { type SyncInput, syncMaps } from "./sync";

/**
 * 枝の地図(#1923)の MCP の道具。人間が、歩きながら Claude アプリと声で話すだけで、自分の地図を読み書きするために使う。
 * 声の会話の AI は mind_list・mind_read・mind_edit を、地図のページは mind_sync だけを使う
 */
type McpServer = Parameters<Parameters<typeof createMcpHandler>[0]>[0];

const READ = { readOnlyHint: true, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const MAP = "地図の名前の一部か、id。省くと、人間が画面でいま開いている地図";
const SPOT = z.union([z.number().int(), z.string()]).nullable().optional();

export function registerMindTools(server: McpServer, ctx: { actor: () => string }) {
  const run = async (fn: () => unknown) => {
    try {
      if (!canUseMind(ctx.actor())) throw new ValidationError(NO_ACCESS);
      const data = fn();
      return { content: [{ type: "text" as const, text: typeof data === "string" ? data : JSON.stringify(data) }] };
    } catch (err) {
      return { content: [{ type: "text" as const, text: `Error: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
    }
  };

  server.registerTool(
    "mind_list",
    {
      title: "枝の地図の一覧",
      description: "人間の枝の地図(マインドマップ)の一覧を読む(#1923)。画面でいま開いている物が先頭。名前・枝の数・画面で選んでいる枝の番号を返す。「マインドマップ」「地図」「枝」の話になったら使う。計画とタスクの話には使わない",
      inputSchema: {},
      annotations: READ,
    },
    () => run(listMindMaps)
  );

  server.registerTool(
    "mind_read",
    {
      title: "枝の地図を読む",
      description:
        "枝の地図(マインドマップ)を、番号つきの字下げで読む(#1923)。下に枝が残っている所は、本数だけが出る。その番号を under に渡すと、続きを読める。" +
        "【声で話す時】枝は、番号と字で呼ぶ(「5番、現場」)。一度に読み上げるのは5本くらいまで。多い時は「大きな枝は6本です」と先に数を言い、どれを聞くかを訊く。「この枝」は、画面で選んでいる番号。地図の id は、声に出さない",
      inputSchema: {
        map: z.string().optional().describe(MAP),
        under: z.number().int().optional().describe("この番号の枝から下だけを読む"),
        depth: z.number().int().min(0).optional().describe("何段下まで読むか(省くと2)"),
        find: z.string().optional().describe("この字を含む枝だけを、親の番号つきで返す"),
        kind: z.string().optional().describe(`この種類の枝だけを返す(${KIND_NAMES})`),
        limit: z.number().int().min(1).optional().describe(`何行まで返すか(省くと30・最大${LIMIT_MAX})`),
      },
      annotations: READ,
    },
    (input: ReadInput) => run(() => readMap(input))
  );

  server.registerTool(
    "mind_edit",
    {
      title: "枝の地図を直す",
      description:
        `枝の地図(マインドマップ)を、人間に頼まれたとおりに直す(#1923)。ops(1〜${MAX_OPS}個)を上から順に行い、1つでも出来なければ、何も変えずに訳を返す。do は次のとおり。` +
        "add=枝を足す(text・under・after・kind・link・link_name・ref)。under を省くと、どこにもつながない枝になる / text=字を直す(n・was・text) / move=移す(n・was・under・after。under が null なら離す) / remove=その枝と下を全部消す(n・was) / set=種類・リンク・タスク・畳む(n・was・kind・link・link_name・fold。空の字は「外す」) / undo・redo=声で直した最後の1回分を戻す・やり直す(1つだけで送る) / new_map=新しい地図(text にまん中の言葉。1つだけで送る)。" +
        `消えるのが${ASK_FROM}本以上の時は、消さずに、読み上げる文と confirm の印が返る。人間が「はい」と言ったら、同じ ops に confirm を付けて呼ぶ。` +
        "【声で話す時】(1) 番号と字を短く言い直してから直す(「5番、現場の下に、倉庫ですね」)。はっきりした頼みは、答えを待たずに直し、足した番号を言う。(2)「さっきの枝」は、この会話で最後に足した・直した枝。「この枝」は、画面で選んでいる枝。どちらか迷ったら、番号を1つ言って確かめる。(3) 聞き違えやすい番号(1番と7番など)と、消す時は、その枝の字も言う。(4) 種類は、頼まれた時だけ付ける。枝に付いたタスクとリンクは、番号や住所でなく、名前で言う。(5) 頼まれていない枝を足さない。案を頼まれたら、先に口で言い、選ばれた物だけを足す",
      inputSchema: {
        map: z.string().optional().describe(`${MAP}。mind_read か mind_list を使った後は、返った id を必ず渡す。undo・redo で省くと、声で最後に直した地図`),
        ops: z
          .array(
            z.object({
              do: z.enum(DO),
              n: z.number().int().optional().describe("直す枝の番号"),
              was: z.string().optional().describe("直す枝の、今の字(一部でもよい)。text・move・remove・set で必ず書く。違えば直さない"),
              under: SPOT.describe("親の番号か、同じ頼みの中で足した枝の ref"),
              after: SPOT.describe("この番号の枝の次に置く。省くと最後"),
              text: z.string().optional().describe("枝の字"),
              kind: z.string().optional().describe(`種類(${KIND_NAMES})。空の字で外す`),
              link: z
                .string()
                .optional()
                .describe("付ける物。my-todo のタスクは番号(例「#12」。枝の字の後ろに番号が付き、画面に題名と状態が出る)、ほかのページは https:// で始まる住所。空の字で、リンクを外す(リンクが無ければ、付いたタスクを外す)"),
              link_name: z.string().optional().describe("link がページの住所の時の、ページの名前(20字くらいまで)。画面では、この名前が枝の下に出る。必ず付ける。付けたリンクの名前だけを替える時は、link を省く"),
              fold: z.boolean().optional().describe("true で畳む・false で開く"),
              ref: z.string().optional().describe("足す枝に付ける仮の名前。後の op の under で使う"),
            })
          )
          .describe("する事の並び"),
        said: z.string().describe(`人間が言った言葉。頼まれた所だけを、そのまま書く(${SAID_MAX}字まで)`),
        confirm: z.string().optional().describe("たくさん消す時に返った印"),
      },
      annotations: WRITE,
    },
    (input: { map?: string; ops: Op[]; said: string; confirm?: string }) => run(() => editMap(input))
  );

  server.registerTool(
    "mind_sync",
    {
      title: "地図のページとの突き合わせ",
      description: "枝の地図のページだけが使う(#1923)。ページの変わった枝を受け取り、声で変わった枝を返す。声の会話と作業では使わない",
      inputSchema: {
        v: z.number().describe("形の版。1"),
        dev: z.string().optional().describe("ページを開いた端末の印"),
        cur: z.string().nullable().optional().describe("画面で開いている地図の id"),
        sel: z.number().nullable().optional().describe("画面で選んでいる枝の番号"),
        maps: z.array(z.record(z.string(), z.unknown())).describe("ページが持っている地図の全部。{ id, rev, top?, nodes? }"),
        names: z.array(z.string()).optional().describe(`名前を知りたいリンクの住所(#1932。${ASK_NAMES}個まで)。返事の names に、タスクなら { task }、ページなら { name }、分からなければ null が入る`),
      },
      annotations: WRITE,
    },
    (input: SyncInput) => run(() => syncMaps(input))
  );
}
