#!/usr/bin/env node
/**
 * my-todo MCP サーバー — REST API の薄いラッパー。
 * Claude Code などの AI セッションからタスクを直接読み書きするための入口。
 *
 * 環境変数:
 *   TODO_API_URL   アプリのベースURL(デフォルト http://localhost:3000)
 *   TODO_API_TOKEN API トークン(.env.local の API_TOKEN と同じ値)
 *   TODO_ACTOR_ID  操作主体の識別子(例: claude-code:main)。履歴に ai:<この値> で記録される
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const BASE_URL = (process.env.TODO_API_URL ?? "http://localhost:3000").replace(/\/$/, "");
const API_TOKEN = process.env.TODO_API_TOKEN ?? "";
const ACTOR_ID = process.env.TODO_ACTOR_ID ?? "mcp";

async function api(method, path, body) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${API_TOKEN}`,
      "X-Actor-Id": ACTOR_ID,
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`${res.status}: ${json.error ?? "request failed"}`);
  }
  return json;
}

function asResult(data) {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

function asError(err) {
  return { content: [{ type: "text", text: `Error: ${err.message}` }], isError: true };
}

const server = new McpServer({ name: "my-todo", version: "0.2.0" });

const taskFields = {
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
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(args)) {
        if (value !== undefined && value !== "") params.set(key, String(value));
      }
      return asResult(await api("GET", `/api/tasks?${params}`));
    } catch (err) {
      return asError(err);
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
      ...taskFields,
    },
  },
  async ({ quick, ...fields }) => {
    try {
      const body = quick !== undefined && quick !== "" ? { quick } : fields;
      return asResult(await api("POST", "/api/tasks", body));
    } catch (err) {
      return asError(err);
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
    try {
      return asResult(await api("GET", `/api/tasks/${id}`));
    } catch (err) {
      return asError(err);
    }
  }
);

server.registerTool(
  "update_task",
  {
    description: "タスクを部分更新する(指定したフィールドのみ変更)",
    inputSchema: { id: z.string(), ...taskFields },
  },
  async ({ id, ...fields }) => {
    try {
      return asResult(await api("PATCH", `/api/tasks/${id}`, fields));
    } catch (err) {
      return asError(err);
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
      const body = { status: "done" };
      if (actualMin !== undefined) body.actualMin = actualMin;
      return asResult(await api("PATCH", `/api/tasks/${id}`, body));
    } catch (err) {
      return asError(err);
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
      return asResult(await api("POST", `/api/tasks/${id}/comments`, { text }));
    } catch (err) {
      return asError(err);
    }
  }
);

server.registerTool(
  "next_ai_tasks",
  {
    description:
      "AI に委任済みで未着手のタスク一覧(autopilot 用)。着手時は update_task で doing に、完了時は complete_task + add_comment で報告する",
    inputSchema: {},
  },
  async () => {
    try {
      return asResult(await api("GET", "/api/tasks?assignee_type=ai&status=todo"));
    } catch (err) {
      return asError(err);
    }
  }
);

server.registerTool(
  "get_stats",
  {
    description: "統計(完了数推移・インボックス滞留・AI処理比率など)を取得する",
    inputSchema: {},
  },
  async () => {
    try {
      return asResult(await api("GET", "/api/stats"));
    } catch (err) {
      return asError(err);
    }
  }
);

await server.connect(new StdioServerTransport());
