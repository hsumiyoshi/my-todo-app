/**
 * リモートMCPエンドポイント(Streamable HTTP)。
 * どのマシン・セッションからも URL + Bearer トークンだけで接続できる:
 *   claude mcp add --transport http my-todo https://<host>/api/mcp \
 *     --header "Authorization: Bearer <API_TOKEN>" \
 *     --header "X-Actor-Id: claude-code:<名前>"
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createMcpHandler } from "mcp-handler";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authenticateApi, type Actor } from "@/lib/auth";
import { computeStats } from "@/lib/stats";
import {
  addComment,
  claimTask,
  createTask,
  deleteTask,
  getTask,
  getTaskActivity,
  listAnswered,
  listNeedsResponse,
  listRejectedOpen,
  listTasks,
  listUnreviewed,
  AUTO_REVIEWER,
  staleTasks,
  STALE_BUNDLE,
  STALE_KIND_LABELS,
  todayStr,
  updateTask,
  type TaskFilters,
  type TaskInput,
  type ViewName,
} from "@/lib/tasks";
import { buildBriefing } from "@/lib/briefing";
import { askQuestion, listOpenQuestions, questionsForTask } from "@/lib/questions";
import { parseQuickInput } from "@/lib/quickparse";

const actorStore = new AsyncLocalStorage<Actor>();

function currentActor(): Actor {
  return actorStore.getStore() ?? "ai:unknown";
}

/**
 * 担当スコープ: 呼び出し元セッション(X-Actor-Id)のタスクか。
 * assigneeId未設定は共有プール(誰でも)。絞り忘れを故障点にしないため、
 * 呼び出し側の引数ではなく接続情報で自動的に決まる
 */
function forMe(task: { assigneeType: string; assigneeId: string | null }, me: Actor): boolean {
  if (task.assigneeType !== "ai") return true;
  if (!task.assigneeId) return true;
  return `ai:${task.assigneeId}` === me;
}

/** 浮上日が未来のタスクは「その日から着手」の意思表示なので、まだ着手対象ではない */
function notDeferred(task: { scheduledDate: string | null }): boolean {
  return !(task.scheduledDate && task.scheduledDate > todayStr());
}

function ok(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
}

function fail(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return { content: [{ type: "text" as const, text: `Error: ${message}` }], isError: true };
}

const taskFieldShapes = {
  title: z.string().optional().describe("タスクのタイトル"),
  description: z.string().optional().describe("説明(Markdown可)"),
  status: z
    .enum(["inbox", "backlog", "todo", "doing", "done", "waiting", "waiting_ext", "archived"])
    .optional(),
  dueDate: z.string().optional().describe("締切 YYYY-MM-DD(空文字で解除)"),
  scheduledDate: z.string().optional().describe("実行予定日 YYYY-MM-DD(空文字で解除)"),
  timeBlockStart: z.string().optional().describe("タイムブロック開始 YYYY-MM-DDTHH:MM:00"),
  timeBlockEnd: z.string().optional().describe("タイムブロック終了 YYYY-MM-DDTHH:MM:00"),
  estimateMin: z.number().int().optional().describe("見積り(分)"),
  actualMin: z.number().int().optional().describe("実績(分)"),
  project: z.string().optional(),
  tags: z.array(z.string()).optional(),
  priority: z.number().int().min(0).max(3).optional().describe("P0=緊急 〜 P3=低"),
  acceptance: z.string().optional().describe("受け入れ条件(AI委任タスクの完了定義)"),
  links: z.array(z.string()).optional().describe("関連URL"),
  assigneeType: z.enum(["human", "ai"]).optional().describe("処理する想定の主体"),
  assigneeId: z
    .string()
    .optional()
    .describe(
      "担当AIの識別子(例 claude-code:haruki)。空文字で解除。未指定でAI起票なら起票者自身、人間起票ならNULL=どのAIでも拾える共有プール"
    ),
  waitingFor: z.string().optional().describe("status=waiting/waiting_ext のとき何を待っているか"),
  recur: z
    .string()
    .optional()
    .describe("繰り返し: day / weekday / week / month / 3d / 2w / 1m(空文字で解除)。完了すると次回分がBacklog+予定日で作られる"),
};

const handler = createMcpHandler(
  (server) => {
    server.registerTool(
      "list_tasks",
      {
        description:
          "タスクを一覧・検索する。view: horizon(人間のホーム画面と同じ母集合=未完了すべて。やる日・締切の軸で見るならこれ) / today(予定日・締切が今日以前。Inboxは除く) / inbox(未整理) / due(締切順) / timeline(指定日のタイムブロック+候補)",
        inputSchema: {
          view: z.enum(["today", "inbox", "due", "timeline", "horizon"]).optional(),
          date: z.string().optional().describe("view=timeline の対象日 YYYY-MM-DD"),
          status: z.string().optional().describe("カンマ区切り可(例: todo,doing)"),
          tag: z.string().optional(),
          project: z.string().optional(),
          assignee_type: z.enum(["human", "ai"]).optional(),
          q: z.string().optional().describe("タイトル・説明の部分一致検索"),
        },
      },
      async (args) => {
        try {
          const filters: TaskFilters = {
            view: args.view as ViewName | undefined,
            date: args.date,
            statuses: args.status?.split(",").filter(Boolean),
            tag: args.tag,
            project: args.project,
            assigneeType: args.assignee_type,
            q: args.q,
          };
          return ok({ tasks: listTasks(filters) });
        } catch (err) {
          return fail(err);
        }
      }
    );

    server.registerTool(
      "create_task",
      {
        description:
          "タスクを作成する(デフォルトで inbox に入る)。quick を使うと簡易記法(#タグ due:tomorrow sched:today every:week @ai p1 ac:条件)を解釈する。置き場は status 引数で指定する(@ai か日付付きなら既定で todo)。注意: assigneeType=ai のタスクは status=todo でないと自動では拾われない(backlogに置くなら scheduled_date で浮上日を設定すること)",
        inputSchema: {
          quick: z
            .string()
            .optional()
            .describe("簡易記法の1行入力。指定時は他のフィールドより優先"),
          ...taskFieldShapes,
        },
      },
      async ({ quick, ...fields }) => {
        try {
          if (quick) {
            const parsed = parseQuickInput(quick, todayStr());
            return ok({
              task: createTask(
                {
                  title: parsed.title,
                  tags: parsed.tags,
                  dueDate: parsed.dueDate,
                  scheduledDate: parsed.scheduledDate,
                  project: parsed.project,
                  // 置き場は quick と一緒に渡した status を優先(記法の status: は廃止)
                  status:
                    (fields as Partial<TaskInput>).status ??
                    (parsed.assigneeType === "ai" || parsed.scheduledDate || parsed.dueDate ? "todo" : undefined),
                  assigneeType: parsed.assigneeType,
                  priority: parsed.priority,
                  acceptance: parsed.acceptance,
                  recur: parsed.recur,
                },
                currentActor()
              ),
            });
          }
          const task = createTask(fields as TaskInput, currentActor());
          if (task.assigneeType === "ai" && task.status === "backlog" && !task.scheduledDate) {
            return ok({
              task,
              warning:
                "⚠ AI担当タスクがBacklogに置かれました。このままではどのAIセッションからも見えず着手されません。scheduled_dateで浮上日を設定するか、着手可能なら status=todo にしてください",
            });
          }
          return ok({ task });
        } catch (err) {
          return fail(err);
        }
      }
    );

    server.registerTool(
      "get_task",
      {
        description: "タスクの詳細と変更履歴・コメントを取得する",
        inputSchema: { id: z.string() },
      },
      async ({ id }) => {
        const task = getTask(id);
        if (!task) return fail(new Error("not found"));
        return ok({ task, questions: questionsForTask(id), activity: getTaskActivity(id) });
      }
    );

    server.registerTool(
      "update_task",
      {
        description: "タスクを部分更新する(指定したフィールドのみ変更)",
        inputSchema: { id: z.string(), ...taskFieldShapes },
      },
      async ({ id, ...fields }) => {
        try {
          // 完了は報告必須の complete_task に一本化する(update_task で報告なしの完了を作らせない)
          if ((fields as Partial<TaskInput>).status === "done") {
            return fail(new Error("完了は complete_task(report必須)を使ってください"));
          }
          const task = updateTask(id, fields as Partial<TaskInput>, currentActor());
          if (!task) return fail(new Error("not found"));
          if (task.assigneeType === "ai" && task.status === "backlog" && !task.scheduledDate) {
            return ok({
              task,
              warning:
                "⚠ AI担当タスクがBacklogにあります。AIセッションからは見えないため、浮上日(scheduled_date)を設定するか todo にしてください",
            });
          }
          return ok({ task });
        } catch (err) {
          return fail(err);
        }
      }
    );

    server.registerTool(
      "complete_task",
      {
        description:
          "タスクを完了にする。report に「何をしたか・受け入れ条件を満たした根拠」を必ず書くこと(コメントとして記録され、人間の検収の材料になる)。AIによる完了は人間の検収待ちになる。未回答の質問が残っていると完了できない(update_task で status=todo に戻すと取り下げられる)。ただし繰り返し(recur)かつ受け入れ条件ありのタスクは自動承認され、人間は後から差し戻せる",
        inputSchema: {
          id: z.string(),
          report: z
            .string()
            .describe("完了報告(必須): 何をした・受け入れ条件を満たした根拠(Markdown可)"),
          actualMin: z.number().int().optional(),
        },
      },
      async ({ id, report, actualMin }) => {
        try {
          if (!report?.trim()) {
            return fail(
              new Error("report は必須です。何をしたか・受け入れ条件を満たした根拠を書いてください")
            );
          }
          const existing = getTask(id);
          if (!existing) return fail(new Error("not found"));
          // done済みへの再completeを許すと、検収を経ずに報告だけ差し替えられてしまう
          if (existing.status === "done" || existing.status === "archived") {
            return fail(
              new Error("既に完了済みです。報告の追記は add_comment を使ってください")
            );
          }
          // 先にステータス遷移(claimガード含む)を通し、成功した場合のみ報告を書く。
          // 逆順だと、拒否されたセッションの偽の完了報告だけが記録されてしまう
          const patch: Partial<TaskInput> = { status: "done" };
          if (actualMin !== undefined) patch.actualMin = actualMin;
          const task = updateTask(id, patch, currentActor());
          if (!task) return fail(new Error("not found"));
          addComment(id, `✅ 完了報告\n${report.trim()}`, currentActor());
          const done = getTask(id) ?? task;
          return ok({
            task: done,
            note:
              done.reviewedBy === AUTO_REVIEWER
                ? "繰り返し・受け入れ条件ありのため自動承認されました(人間は後から差し戻せます)"
                : "人間の検収待ちになりました",
          });
        } catch (err) {
          return fail(err);
        }
      }
    );

    server.registerTool(
      "ask_human",
      {
        description:
          "人間の判断が必要なとき、構造化された質問を発行する。タスクは自動で「判断待ち」になり、人間に即時プッシュ通知される。回答が付くとタスクは自動でTodoに戻り、次のセッションが start_session の answered と get_briefing で回答を見て再開できる。不要になった質問は update_task で status=todo に戻すと取り下げられる。コメントに質問を埋めるより必ずこちらを使うこと",
        inputSchema: {
          task_id: z.string(),
          question: z.string().describe("判断してほしい内容(具体的に)"),
          options: z
            .array(z.string())
            .optional()
            .describe("選択肢(あれば)。人間は1キーで回答できる"),
        },
      },
      async ({ task_id, question, options }) => {
        try {
          return ok({
            question: askQuestion(task_id, question, options, currentActor()),
            note: "タスクは判断待ちになった。回答が付くまでこのタスクは触らず、別のタスクへ移るかセッションを終える。回答は次の start_session の answered に届く",
          });
        } catch (err) {
          return fail(err);
        }
      }
    );

    server.registerTool(
      "claim_task",
      {
        description:
          "タスクの着手を宣言する(作業占有)。他のセッションとの二重着手を防ぐ。占有は24時間で自動失効するほか、doing以外へのステータス遷移・担当が人間に戻った時点で自動的に解除される(明示的なreleaseは不要)。着手前に必ず呼ぶこと",
        inputSchema: { task_id: z.string() },
      },
      async ({ task_id }) => {
        try {
          const result = claimTask(task_id, currentActor());
          if (!result.ok && result.heldBy) {
            return ok({
              claimed: false,
              heldBy: result.heldBy,
              note: "別のセッションが作業中です。このタスクには着手しないでください",
            });
          }
          if (!result.ok) return fail(new Error("not found"));
          return ok({ claimed: true, task: result.task });
        } catch (err) {
          return fail(err);
        }
      }
    );

    server.registerTool(
      "get_briefing",
      {
        description:
          "タスク1件の完全な作業指示書(Markdown)を取得する。説明・受け入れ条件・関連資料・過去の質問と回答・検収の差し戻し理由(全文)・前回の完了報告・直近コメント・関連タスクが揃っているので、着手前に必ず読むこと",
        inputSchema: { task_id: z.string() },
      },
      async ({ task_id }) => {
        const briefing = buildBriefing(task_id);
        if (!briefing) return fail(new Error("not found"));
        return ok({ markdown: briefing.markdown });
      }
    );

    server.registerTool(
      "start_session",
      {
        description:
          "セッション開始時に必ず最初に呼ぶ状況同期ツール。返すもの: 自分が着手中のタスク(inProgress) / AI委任の未着手タスク(delegatedTodo) / 差し戻されたタスク+理由(rejected — 最優先で対応) / 質問に回答が付いたタスク(answered) / 人間コメントに未応答のタスク(needsResponse — add_commentで返信) / 未回答の質問 / 停滞 / 検収待ち内訳。この結果に従って作業を選ぶこと",
        inputSchema: {},
      },
      async () => {
        const me = currentActor();
        // 担当スコープ(forMe)+他セッションが作業占有中のタスクは提示しない
        const delegated = listTasks({ assigneeType: "ai", statuses: ["todo"] }).filter(
          (t) =>
            forMe(t, me) &&
            notDeferred(t) &&
            !(
              t.claimedBy &&
              t.claimedBy !== me &&
              t.claimedAt &&
              Date.now() - new Date(t.claimedAt).getTime() < 24 * 3600_000
            )
        );
        // 停滞はAIに関係する束(AIが止まっている)だけを渡す。人間側の停滞は件数だけ
        const allStale = staleTasks();
        const stale = allStale
          .filter((s) => STALE_BUNDLE[s.kind] === "ai" && forMe(s.task, me))
          .map((s) => ({
            kind: s.kind,
            label: STALE_KIND_LABELS[s.kind],
            task: { id: s.task.id, seq: s.task.seq, title: s.task.title, status: s.task.status },
          }));
        const humanStaleCount = allStale.filter((s) => STALE_BUNDLE[s.kind] !== "ai").length;
        // 委任一覧は要約にし、優先度 → 古い順に並べる(上から取れば古い委任が後回しにならない)
        const delegatedSummary = [...delegated]
          .sort(
            (a, b) =>
              (a.priority ?? 9) - (b.priority ?? 9) || a.createdAt.localeCompare(b.createdAt)
          )
          .map((t) => ({
            id: t.id,
            seq: t.seq,
            title: t.title,
            priority: t.priority,
            dueDate: t.dueDate,
            hasAcceptance: !!t.acceptance,
            assigneeId: t.assigneeId,
          }));
        // 自分が着手したまま(doing)のタスク。前回の続きを最初に拾えるようにする
        const inProgress = listTasks({ assigneeType: "ai", statuses: ["doing"] })
          .filter((t) => t.claimedBy === me)
          .map((t) => ({ id: t.id, seq: t.seq, title: t.title, claimedAt: t.claimedAt }));
        const answered = listAnswered()
          .filter((a) => forMe(a.task, me))
          .map((a) => ({
            task: { id: a.task.id, seq: a.task.seq, title: a.task.title, status: a.task.status },
            answer: a.answer,
            answeredAt: a.answeredAt,
          }));
        const unreviewedTasks = listUnreviewed();
        const rejected = listRejectedOpen()
          .filter((r) => forMe(r.task, me))
          .map((r) => ({
            task: { id: r.task.id, seq: r.task.seq, title: r.task.title, status: r.task.status },
            reason: r.reason,
            rejectedAt: r.rejectedAt,
          }));
        const needsResponse = listNeedsResponse()
          .filter((n) => forMe(n.task, me))
          .map((n) => ({
            task: { id: n.task.id, seq: n.task.seq, title: n.task.title, status: n.task.status },
            comment: n.comment,
            commentAt: n.commentAt,
          }));
        return ok({
          delegatedTodo: delegatedSummary,
          rejected,
          needsResponse,
          inProgress,
          answered,
          openQuestions: listOpenQuestions(),
          unreviewedCount: unreviewedTasks.length,
          unreviewedByOrigin: {
            aiCreated: unreviewedTasks.filter((t) => t.createdBy.startsWith("ai:")).length,
            humanCreated: unreviewedTasks.filter((t) => !t.createdBy.startsWith("ai:")).length,
          },
          stale,
          humanStaleCount,
          guide:
            "優先順: 0) inProgress(自分が着手中の続き) 1) rejected(差し戻し理由に対応。get_briefingに理由全文が載る) 2) answered(質問への回答を読み、update_taskでdoingにして再開) 3) needsResponse(人間のコメントにadd_commentで返信。作業が要るならdoingにして着手) 4) delegatedTodo の先頭(優先度→古い順)から claim_task → get_briefing → update_taskでdoing 5) 迷ったら ask_human で質問し、回答が付くまでそのタスクは触らない 6) 完了は complete_task(report必須。未回答の質問があると完了できない)。doing にすると自動で作業占有(claim)される。占有が24時間更新されないと Todo に戻って共有プールに入る",
        });
      }
    );

    server.registerTool(
      "add_comment",
      {
        description: "タスクにコメントを残す(作業報告・引き継ぎメモなど)",
        inputSchema: { id: z.string(), text: z.string() },
      },
      async ({ id, text }) => {
        try {
          if (!addComment(id, text, currentActor())) return fail(new Error("not found"));
          return ok({ ok: true });
        } catch (err) {
          return fail(err);
        }
      }
    );

    server.registerTool(
      "delete_task",
      {
        description: "タスクを削除する(履歴は残る)。人間の指示がある場合のみ使うこと",
        inputSchema: { id: z.string() },
      },
      async ({ id }) => {
        if (!deleteTask(id, currentActor())) return fail(new Error("not found"));
        return ok({ ok: true });
      }
    );

    server.registerTool(
      "next_ai_tasks",
      {
        description:
          "AIに委任済みで着手可能なタスク一覧(autopilot用)。他セッションが作業占有中(claim)のタスクと、浮上日(scheduled_date)が未来のタスク(=その日まで着手しない意思表示)は除外される。着手時は claim_task → get_briefing → update_task で doing に、完了時は complete_task(report付き)",
        inputSchema: {},
      },
      async () => {
        const me = currentActor();
        const tasks = listTasks({ assigneeType: "ai", statuses: ["todo"] }).filter(
          (t) =>
            forMe(t, me) &&
            notDeferred(t) &&
            !(
              t.claimedBy &&
              t.claimedBy !== me &&
              t.claimedAt &&
              Date.now() - new Date(t.claimedAt).getTime() < 24 * 3600_000
            )
        );
        return ok({ tasks });
      }
    );

    server.registerTool(
      "get_stats",
      {
        description:
          "統計を取得する: 完了数推移・AI処理比率・検収待ち/検収通過率・未回答質問数と応答時間・インボックス滞留など",
        inputSchema: {},
      },
      async () => ok(computeStats())
    );
  },
  { serverInfo: { name: "my-todo", version: "0.3.0" } }
);

async function authedHandler(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  return actorStore.run(actor, () => handler(req));
}

export { authedHandler as GET, authedHandler as POST, authedHandler as DELETE };
