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
  createTask,
  deleteTask,
  getTask,
  getTaskActivity,
  listTasks,
  todayStr,
  updateTask,
  type TaskFilters,
  type TaskInput,
  type ViewName,
} from "@/lib/tasks";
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
          "タスクを一覧・検索する。view: today(今日やる+期限切れ) / inbox(未整理) / due(期限順) / timeline(指定日のタイムブロック+候補)",
        inputSchema: {
          view: z.enum(["today", "inbox", "due", "timeline"]).optional(),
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
        return ok({ task, activity: getTaskActivity(id) });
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
        description: "タスクを完了にする。actualMin で実績時間(分)も記録できる",
        inputSchema: { id: z.string(), actualMin: z.number().int().optional() },
      },
      async ({ id, actualMin }) => {
        try {
          const patch: Partial<TaskInput> = { status: "done" };
          if (actualMin !== undefined) patch.actualMin = actualMin;
          const task = updateTask(id, patch, currentActor());
          if (!task) return fail(new Error("not found"));
          return ok({ task });
        } catch (err) {
          return fail(err);
        }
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
          "AIに委任済みで未着手のタスク一覧(autopilot用)。着手時は update_task で doing に、完了時は complete_task + add_comment で報告する",
        inputSchema: {},
      },
      async () => ok({ tasks: listTasks({ assigneeType: "ai", statuses: ["todo"] }) })
    );

    server.registerTool(
      "get_stats",
      {
        description: "統計(完了数推移・インボックス滞留・AI処理比率など)を取得する",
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
