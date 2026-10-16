/**
 * 練習帳のセッション(ハルキのサブスクの Claude Code)向けの MCP エンドポイント(Streamable HTTP)。
 * アプリのサーバーは Claude を呼ばない。セッションがここから仕事を拾い、問い・「なぜ」・返りを書き戻す。
 *   claude mcp add --transport http renshu https://sumiyoshi-renshu.fly.dev/api/mcp \
 *     --header "Authorization: Bearer <RENSHU_API_TOKEN>"
 */
import { createMcpHandler } from "mcp-handler";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { isApiTokenValid } from "@/lib/auth";
import { addDays, askWhy, duePoints, getDay, giveFeedback, jstNow, listDays, MATERIALS, pendingWork, prepareQuestion, type Day } from "@/lib/days";
import { sendPushToAll } from "@/lib/push";
import { SESSION_RULES } from "@/lib/rules";

const ok = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data, null, 1) }] });
const fail = (err: unknown) => ({ content: [{ type: "text" as const, text: `エラー: ${err instanceof Error ? err.message : String(err)}` }], isError: true });
const appUrl = () => (process.env.APP_URL ?? "https://sumiyoshi-renshu.fly.dev").replace(/\/$/, "");
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("日本の日付 YYYY-MM-DD");

/** セッションに渡す1日の形。録音は取り出す道を添える */
function forSession(day: Day) {
  return {
    ...day,
    recordings: day.recordings.map((r) => ({ ...r, url: `${appUrl()}/api/agent/recordings/${r.id}` })),
    howToDownload: 'curl -sf -H "Authorization: Bearer $RENSHU_API_TOKEN" -o <ファイル名> <url>',
  };
}

const handler = createMcpHandler(
  (server) => {
    server.registerTool(
      "renshu_status",
      {
        description: `練習帳の今やる仕事と、最近の様子。最初に呼ぶ。\n- pending: question(その日の問いを用意する)/ why(「なぜ」を返す)/ feedback(返りを書く)\n- recent: 最近14日の問いと材料(材料を偏らせないため)\n- duePoints: 言い直す日が来た要点(問いを用意する時に1つ選んで recall_point_id に渡す)\n決まり:\n${SESSION_RULES}`,
        inputSchema: {},
      },
      async () => {
        try {
          const { date: today } = jstNow();
          return ok({
            today,
            pending: pendingWork(),
            recent: listDays(14).map((d) => ({ date: d.date, material: d.material, question: d.question, status: d.status, summary: d.feedback?.summary ?? null })),
            duePoints: duePoints(addDays(today, 1)),
            materials: MATERIALS,
          });
        } catch (e) {
          return fail(e);
        }
      },
    );
    server.registerTool(
      "get_day",
      {
        description: "1日分(問い・調子・状態・「なぜ」・返り・録音の一覧)。録音は url から curl で取り出して文字にする(ffmpeg と faster-whisper)",
        inputSchema: { date },
      },
      async ({ date: d }) => {
        try {
          const day = getDay(d);
          return day ? ok(forSession(day)) : fail(new Error(`この日はありません: ${d}`));
        } catch (e) {
          return fail(e);
        }
      },
    );
    server.registerTool(
      "prepare_question",
      {
        description: `その日の問いを用意する(答え始める前なら書き直せる)。材料は work(仕事の専門)/ book(名著)/ news(ニュース)/ other。言い直させたい要点があれば recall_point_id に渡す(画面には要点の手がかりだけ出る)。\n${SESSION_RULES}`,
        inputSchema: {
          date,
          question: z.string().describe("1分で答えられる問い。模範文は付けない"),
          material: z.enum(["work", "book", "news", "other"]),
          source: z.string().optional().describe("出典(URL や書名・章)"),
          recall_point_id: z.number().int().optional().describe("言い直す要点の id(duePoints から選ぶ)"),
        },
      },
      async (a) => {
        try {
          return ok(prepareQuestion({ date: a.date, question: a.question, material: a.material, source: a.source, recallPointId: a.recall_point_id }));
        } catch (e) {
          return fail(e);
        }
      },
    );
    server.registerTool(
      "ask_why",
      {
        description: "答えを聞いて、「なぜ」を1回だけ問い返す(status=waiting_why の日)。本人に通知が届く。答えの見本は書かない",
        inputSchema: { date, why: z.string().describe("答えの中の一番大事な主張に、理由を1段深く聞く問い") },
      },
      async (a) => {
        try {
          const day = askWhy(a.date, a.why);
          await sendPushToAll({ title: "練習帳", body: "「なぜ」が届きました。1分で答えてください", url: "/", tag: `why-${a.date}` });
          return ok({ date: day.date, status: day.status });
        } catch (e) {
          return fail(e);
        }
      },
    );
    server.registerTool(
      "give_feedback",
      {
        description: `返りを書く(status=waiting_feedback の日)。本人に通知が届く。\n- summary: 要点1行 / notes: 日本語の指摘(3つまで)/ techniques: 使えた話し方の技法\n- metrics: 文字起こしから出した数字(seconds 話した秒数・charsPerMin 1分あたりの文字数・pauses 1秒以上の間・fillers「えー」などの数)\n- transcripts: 書き起こし(recall / answer / why)\n- new_point: この日の要点を、間隔をあけて言い直す物として残す(cue は画面に出す手がかり。要点そのものは出さない)\n- reviewed_point: この日に言い直した要点の、次に言い直す日\n${SESSION_RULES}`,
        inputSchema: {
          date,
          summary: z.string(),
          notes: z.array(z.string()).max(3).optional(),
          techniques: z.array(z.string()).max(5).optional(),
          metrics: z.object({ seconds: z.number().optional(), charsPerMin: z.number().optional(), pauses: z.number().optional(), fillers: z.number().optional() }).optional(),
          transcripts: z.object({ recall: z.string().optional(), answer: z.string().optional(), why: z.string().optional() }).optional(),
          new_point: z.object({ text: z.string(), cue: z.string(), due: date }).optional(),
          reviewed_point: z.object({ id: z.number().int(), due: date }).optional(),
        },
      },
      async (a) => {
        try {
          const day = giveFeedback(a.date, {
            summary: a.summary,
            notes: a.notes,
            techniques: a.techniques,
            metrics: a.metrics,
            transcripts: a.transcripts,
            newPoint: a.new_point ?? null,
            reviewedPoint: a.reviewed_point ?? null,
          });
          await sendPushToAll({ title: "練習帳", body: `返りが届きました: ${day.feedback?.summary ?? ""}`.slice(0, 120), url: "/", tag: `feedback-${a.date}` });
          return ok({ date: day.date, status: day.status });
        } catch (e) {
          return fail(e);
        }
      },
    );
  },
  { serverInfo: { name: "my-renshu", version: "0.1.0" } },
);

async function authedHandler(req: NextRequest) {
  if (!isApiTokenValid(req.headers.get("authorization"))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return handler(req);
}

export { authedHandler as GET, authedHandler as POST, authedHandler as DELETE };
