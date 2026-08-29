/**
 * リモートMCPエンドポイント(Streamable HTTP)。
 * どのマシン・セッションからも URL + Bearer トークンだけで接続できる:
 *   claude mcp add --transport http my-todo https://<host>/api/mcp \
 *     --header "Authorization: Bearer <API_TOKEN>" \
 *     --header "X-Actor-Id: claude-code:<名前>"
 * ローカルの mcp/server.mjs(stdio版)と同等のツールを提供する。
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
  listTasks,
  listUnreviewed,
  staleTasks,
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
  waitingFor: z.string().optional().describe("status=waiting/waiting_ext のとき何を待っているか"),
};

const handler = createMcpHandler(
  (server) => {
    server.registerTool(
      "list_tasks",
      {
        description:
          "タスクを一覧・検索する。view: horizon(人間のホーム画面と同じ母集合=未完了すべて。期限軸で見るならこれ) / today(予定日・期限が今日以前) / inbox(未整理) / due(期限順) / timeline(指定日のタイムブロック+候補)",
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
          "タスクを作成する(デフォルトで inbox に入る)。quick を使うと簡易記法(#タグ due:tomorrow sched:today)を解釈する",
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
                  status: parsed.status ?? (parsed.assigneeType === "ai" ? "todo" : undefined),
                  assigneeType: parsed.assigneeType,
                  priority: parsed.priority,
                  acceptance: parsed.acceptance,
                },
                currentActor()
              ),
            });
          }
          return ok({ task: createTask(fields as TaskInput, currentActor()) });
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
          const task = updateTask(id, fields as Partial<TaskInput>, currentActor());
          if (!task) return fail(new Error("not found"));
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
          "タスクを完了にする。report に「何をしたか・受け入れ条件を満たした根拠」を必ず書くこと(コメントとして記録され、人間の検収の材料になる)。AIによる完了は人間の検収待ちになる",
        inputSchema: {
          id: z.string(),
          report: z
            .string()
            .optional()
            .describe("完了報告: 何をした・受け入れ条件を満たした根拠(Markdown可)"),
          actualMin: z.number().int().optional(),
        },
      },
      async ({ id, report, actualMin }) => {
        try {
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
          if (report?.trim()) {
            addComment(id, `✅ 完了報告\n${report.trim()}`, currentActor());
            return ok({ task, note: "人間の検収待ちになりました" });
          }
          return ok({
            task,
            note: "人間の検収待ちになりました。⚠ reportがありません — 検収者は受け入れ条件と報告を見比べて判断するため、add_commentで完了報告を必ず残してください",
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
          "人間の判断が必要なとき、構造化された質問を発行する。タスクは自動で「判断待ち」になり、人間に即時プッシュ通知される。回答が付くとタスクは自動でTodoに戻り、次のセッションが get_briefing で回答を見て再開できる。コメントに質問を埋めるより必ずこちらを使うこと",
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
          return ok({ question: askQuestion(task_id, question, options, currentActor()) });
        } catch (err) {
          return fail(err);
        }
      }
    );

    server.registerTool(
      "claim_task",
      {
        description:
          "タスクの着手を宣言する(作業占有)。他のセッションとの二重着手を防ぐ。占有は24時間で自動失効する。着手前に必ず呼ぶこと",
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
          "タスク1件の完全な作業指示書(Markdown)を取得する。説明・受け入れ条件・関連資料・過去の質問と回答・直近コメント・関連タスクが揃っているので、着手前に必ず読むこと",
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
          "セッション開始時に必ず最初に呼ぶ状況同期ツール。AI委任の未着手タスク、回答が付いて再開可能になったタスク、未回答の質問、停滞、検収待ち件数を1コールで返す。この結果に従って作業を選ぶこと",
        inputSchema: {},
      },
      async () => {
        const me = currentActor();
        // 他セッションが作業占有中のタスクは新セッションに提示しない(next_ai_tasksと同基準)
        const delegated = listTasks({ assigneeType: "ai", statuses: ["todo"] }).filter(
          (t) =>
            !(
              t.claimedBy &&
              t.claimedBy !== me &&
              t.claimedAt &&
              Date.now() - new Date(t.claimedAt).getTime() < 24 * 3600_000
            )
        );
        const stale = staleTasks().map((s) => ({
          kind: s.kind,
          label: STALE_KIND_LABELS[s.kind],
          task: { id: s.task.id, seq: s.task.seq, title: s.task.title, status: s.task.status },
        }));
        return ok({
          delegatedTodo: delegated,
          openQuestions: listOpenQuestions(),
          unreviewedCount: listUnreviewed().length,
          stale,
          guide:
            "1) delegatedTodo から1件選び claim_task → get_briefing → 着手(update_taskでdoing) 2) 迷ったら ask_human 3) 完了は complete_task(report必須)",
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
          "AIに委任済みで未着手のタスク一覧(autopilot用)。他セッションが作業占有中(claim)のタスクは除外される。着手時は claim_task → get_briefing → update_task で doing に、完了時は complete_task(report付き)",
        inputSchema: {},
      },
      async () => {
        const me = currentActor();
        const tasks = listTasks({ assigneeType: "ai", statuses: ["todo"] }).filter(
          (t) =>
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
