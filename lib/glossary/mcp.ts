import { z } from "zod";
import type { createMcpHandler } from "mcp-handler";
import { COMMON_KB, kbName, LIMITS, proposeTerms, resolveKbForHuman, searchTerms, withdrawDrafts, type GlossaryTerm } from "./store";
import { anonymousWriteError } from "../auth";

/**
 * 言葉の表(#766)の MCP の道具。読む・探すのはどの AI も(すべての表)。案を出すのは、共通の表と自分の表だけ。
 * 承認・直す・消すのは人間の画面だけ(AI の道具は無い)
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

/** AI に返す形。空の欄は省く */
const brief = (t: GlossaryTerm) => ({
  id: t.id,
  kb: t.kb,
  kbName: kbName(t.kb),
  term: t.term,
  means: t.means,
  ...(t.notMeans ? { notMeans: t.notMeans } : {}),
  ...(t.example ? { example: t.example } : {}),
  ...(t.former.length ? { former: t.former } : {}),
  ...(t.status === "draft" ? { status: "draft", proposedBy: t.proposedBy, ...(t.replacesId ? { replaces: t.replacesId } : {}) } : {}),
});

export const GLOSSARY_RULES =
  "定義を決めるのは人間。AI は案を出し、人間が画面(言葉の表)で承認すると表に入る。人間は画面で直せる。" +
  "指す物は、ほかの AI が読んで同じ物を思い浮かべられるように、1〜2文で書く。取り違えやすい物は「指さない物」に書く。前の呼び名は「旧称」に書く";

export function registerGlossaryTools(server: McpServer, ctx: Context) {
  server.registerTool(
    "glossary_search",
    {
      description:
        "言葉の表(どの AI も同じ意味で言葉を使うための表)を、言葉で探す。共通の表と、すべての AI の表から探す。" +
        "共通の表と自分の表は start_session の glossary に毎回届くので、ふだんはここを呼ばなくてよい。ほかの AI の持ち場の言葉や、旧称で探す時に使う。" +
        "q を省くと、kb の表(省けば全部)の言葉を全部返す。並びは、言葉・旧称がそのまま同じ物が先",
      inputSchema: {
        q: z.string().optional().describe("探す語(空白で区切ると、すべてを含む物)。言葉・旧称・指す物・指さない物・例から探す"),
        kb: z.string().optional().describe("表を絞る: common(共通)・AI のセッション名(claude-code:haruki など)・呼び名(事業AI など)"),
        include_drafts: z.boolean().optional().describe("true で、人間が承認する前の案も返す(status: draft)"),
      },
    },
    async ({ q, kb, include_drafts }) => {
      try {
        const kbId = kb ? (kb === COMMON_KB ? COMMON_KB : resolveKbForHuman(kb)) : undefined;
        const hits = searchTerms(q ?? "", { kb: kbId, includeDrafts: include_drafts === true });
        return ok({ count: hits.length, terms: hits.slice(0, 100).map(brief), ...(hits.length > 100 ? { omitted: hits.length - 100 } : {}) });
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "glossary_propose",
    {
      description:
        `言葉の表に、言葉の案を出す(新しい言葉・すでにある言葉の直し)。1回に${LIMITS.perCall}語まで。${GLOSSARY_RULES}。` +
        "出せるのは、共通の表(kb: common。TODO アプリと AI の仕事の言葉)と、自分の表(kb を省く。自分の持ち場の言葉)だけ。" +
        "同じ表に同じ言葉があれば、その言葉を直す案になる。直す案で省いた欄(指さない物・例・旧称)は今の中身のまま(消す時は空文字・空の配列を渡す)。名前を変える案は replaces に直す先の id を渡す。" +
        "自分が前に出した同じ言葉の案は、書き換わる(案が重ならない)。承認済みと中身が同じ案は出さない(skipped)。" +
        "どれかの語が通らない時は、どの語も出さない。人間に通知は届かない(画面のメニューに承認待ちの数が出るだけ)ので、出した事は、頼まれたタスクの報告(あなたの分)に書く。" +
        "withdraw に id を渡すと、自分の承認前の案を取り下げる",
      inputSchema: {
        terms: z
          .array(
            z.object({
              term: z.string().describe(`言葉(${LIMITS.term}字まで)`),
              means: z.string().describe(`指す物(${LIMITS.means}字まで)`),
              not_means: z.string().optional().describe(`指さない物(${LIMITS.notMeans}字まで)`),
              example: z.string().optional().describe(`例(${LIMITS.example}字まで)`),
              former: z.array(z.string()).optional().describe(`旧称(前の呼び名。${LIMITS.former}つまで)`),
              kb: z.string().optional().describe("common で共通の表。省くと自分の表"),
              replaces: z.number().int().optional().describe("名前を変える案の時、直す先の言葉の id(glossary_search で分かる)"),
              reason: z.string().optional().describe(`案の訳(人間が承認する時に読む。${LIMITS.reason}字まで)`),
            })
          )
          .optional()
          .describe("出す案"),
        withdraw: z.array(z.number().int()).optional().describe("取り下げる、自分の承認前の案の id"),
      },
    },
    async ({ terms, withdraw }) => {
      try {
        const actor = ctx.actor();
        const anonymous = anonymousWriteError(actor);
        if (anonymous) throw new Error(anonymous);
        if (!terms?.length && !withdraw?.length) throw new Error("terms か withdraw を渡してください");
        const withdrawn = withdraw?.length ? withdrawDrafts(withdraw, actor) : 0;
        const r = terms?.length
          ? proposeTerms(
              terms.map((t) => ({ term: t.term, means: t.means, notMeans: t.not_means, example: t.example, former: t.former, kb: t.kb, replaces: t.replaces, reason: t.reason })),
              actor
            )
          : { proposed: [], skipped: [] };
        return ok({
          ...r,
          ...(withdrawn ? { withdrawn } : {}),
          ...(r.proposed.length ? { note: "人間が画面(言葉の表)で承認すると表に入り、start_session の glossary に届く。承認を頼む時は、タスクの報告の「あなたの分」に書く" } : {}),
        });
      } catch (e) {
        return fail(e);
      }
    }
  );
}
