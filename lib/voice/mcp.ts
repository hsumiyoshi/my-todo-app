import { z } from "zod";
import type { createMcpHandler } from "mcp-handler";
import { canReadVoice, NO_VOICE_ACCESS } from "./access";
import { addDigest, digestContext, getConversation, markProcessed, pendingConversations, searchConversations } from "./store";
import { MAX_LEN } from "./model";

/**
 * 聞き取り(#398)の MCP の道具。区切れた会話の全文を読み、要約を残す。
 * 読めるのは名指しのAIだけ(lib/voice/access.ts)。やることの起票は create_task、行事や約束の日は add_day_note を使う。
 * 要約した後も voice_search・voice_get で読み直せる(#398 の C)。1日・1週のまとめは voice_add_digest で残す(#398 の E)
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

export function registerVoiceTools(server: McpServer, ctx: Context) {
  const allowed = () => {
    const actor = ctx.actor();
    if (!canReadVoice(actor)) throw new Error(NO_VOICE_ACCESS);
    return actor;
  };

  server.registerTool(
    "voice_pending",
    {
      description:
        "聞き取り(#398)で、区切れてまだ要約していない会話を古い順に読む。segments は話した順の文で、is_user=true が人間本人の声。読んだら、やることは create_task(既定は Inbox・担当は人間)、相手がすると言ったことは他者待ち(status=waiting_ext と waitingFor)で起票する。行事や約束の日は add_day_note で日付に残す。もらった物・してもらったことは要約に書き、最後に voice_done で要約を残す。金額・番号・パスワードはタスクに書き写さない。source=omi は Omi の会話(#1131。始まりと終わりは録った時刻。本体に録りためて後で届いた会話は、録った日が今日より前の事がある。録った日が数日前なら、その日を基準に読み、過ぎた日の約束は起票しない)。source=live は、Omi の会話が届かなかった下書き。omi は、この会話の Omi の要約(0件か1件。料金の枠を使い切ると後回しになり、空の事もある)。読み違いを確かめる手がかりにしてよいが、やる事・約束・行事の日は全文(segments)から拾う",
      inputSchema: { limit: z.number().int().min(1).max(20).optional() },
    },
    async ({ limit }) => {
      try {
        allowed();
        return ok({ conversations: pendingConversations(limit ?? 5) });
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "voice_done",
    {
      description: `聞き取りの会話1件に、題名(${MAX_LEN.title}字まで)・要約(${MAX_LEN.summary}字まで)・起票したタスクのID(task_ids、任意)・付けた日付の注記のID(note_ids、任意。add_day_note の応答の day.id)を残し、要約済みにする。人間は my-todo の聞き取りの画面で要約と全文を読む`,
      inputSchema: {
        id: z.number().int(),
        title: z.string(),
        summary: z.string(),
        task_ids: z.array(z.string()).max(20).optional(),
        note_ids: z.array(z.number().int()).max(20).optional(),
      },
    },
    async ({ id, title, summary, task_ids, note_ids }) => {
      try {
        const actor = allowed();
        return ok({ conversation: markProcessed(id, { title, summary, task_ids, note_ids }, actor) });
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "voice_search",
    {
      description:
        "聞き取り(#398)の会話を探す(要約した後の会話も含む)。q は空白で区切った言葉が全部入る物(題名・要約・全文のどこか)。from・to は日本時間の YYYY-MM-DD(両端を含む)。kept=true なら人間が「残す」にした会話だけ。新しい順に、題名・要約・当たった所(hits)を返す。全文は voice_get で1件ずつ読む。人間に「先週Aさんと何を話した?」と聞かれた時に使う",
      inputSchema: {
        q: z.string().max(100).optional(),
        from: z.string().optional(),
        to: z.string().optional(),
        kept: z.boolean().optional(),
        limit: z.number().int().min(1).max(50).optional(),
      },
    },
    async ({ q, from, to, kept, limit }) => {
      try {
        allowed();
        return ok({ conversations: searchConversations({ q, from, to, kept, limit: limit ?? 20 }) });
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "voice_get",
    {
      description: "聞き取りの会話1件を、全文(segments)ごと読む。id は voice_search や voice_pending の結果にある。omi は、この会話の Omi の要約(#813。0件か1件)。mergedInto があれば、Omi の会話に取り込んだ下書きなので、その id を読む(#1131)",
      inputSchema: { id: z.number().int() },
    },
    async ({ id }) => {
      try {
        allowed();
        const c = getConversation(id);
        if (!c) throw new Error("会話が見つかりません");
        return ok({ conversation: c });
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "voice_digest_context",
    {
      description:
        "1日のまとめ(kind=day、period_start はその日)・1週の振り返り(kind=week、period_start は月曜)・記録庫に渡す週の要点(kind=share、period_start は月曜。#1203)を書く材料を読む。期間に始まった(録った)会話の題名・要約・Omi の題名と要約(omiTitle・omiOverview)と、週ならその週の1日のまとめを返す。全文は付けない(要る時は voice_get)。existing は、もう書いたまとめ。本体に録りためた会話は後から届くので、前の日のまとめを書き直す事がある",
      inputSchema: { kind: z.enum(["day", "week", "share"]), period_start: z.string() },
    },
    async ({ kind, period_start }) => {
      try {
        allowed();
        return ok(digestContext(kind, period_start));
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "voice_add_digest",
    {
      description:
        `1日のまとめ・1週の振り返り・記録庫に渡す週の要点を残す。同じ期間のまとめは書き直す。` +
        `day と week は${MAX_LEN.digest}字まで。人間は聞き取りの画面の上で読む。金額・番号・パスワードは書き写さない。` +
        `share(記録庫に渡す週の要点。#1203)は、月曜に1週の振り返りと一緒に書く。3〜6行・${MAX_LEN.share}字まで。` +
        `よく出た話題・決まった事・出てきたやる事(タスクの番号)を書く。記録庫の週の集計に載り、どの AI も読む。` +
        `そのため、人の名前・取引先の名前・金額・番号・家族の言葉・本業(勤め先や案件)の話は書かない。` +
        `人の聞き分けと文字起こしには誤りが多いので、人は「家族」「仕事の相手」のように書き、話しただけの事は「会話で出た」と書く。` +
        `金額と長い番号(7桁以上・電話の形)は断る`,
      inputSchema: { kind: z.enum(["day", "week", "share"]), period_start: z.string(), text: z.string() },
    },
    async ({ kind, period_start, text }) => {
      try {
        const actor = allowed();
        return ok({ digest: addDigest({ kind, period_start, text }, actor) });
      } catch (e) {
        return fail(e);
      }
    }
  );
}
