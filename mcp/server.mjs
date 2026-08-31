#!/usr/bin/env node
/**
 * my-todo MCP サーバー — REST API の薄いラッパー。
 * Claude Code などの AI セッションからタスクを直接読み書きするための入口。
 *
 * 環境変数:
 *   TODO_API_URL   アプリのベースURL(デフォルト http://localhost:3000)
 *   TODO_API_TOKEN API トークン(.env.local の API_TOKEN と同じ値)
 *   TODO_ACTOR_ID  操作主体の識別子(例: claude-code:main)。履歴に ai:<この値> で記録される
 *
 * 注: delete_task は意図的に提供しない(削除は人間の明示指示がある場面に限るため、
 *     必要ならリモートMCP(/api/mcp)側を使う)。検収・質問回答ツールはどちらにも無い(人間専用)。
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

const server = new McpServer({ name: "my-todo", version: "0.4.0" });

const CLAIM_TTL_MS = 24 * 60 * 60 * 1000;

/** 別セッションのアクティブなclaimが付いているか */
function claimedByOther(task) {
  return (
    task.claimedBy &&
    task.claimedBy !== `ai:${ACTOR_ID}` &&
    task.claimedAt &&
    Date.now() - new Date(task.claimedAt).getTime() < CLAIM_TTL_MS
  );
}

/** 担当スコープ: 自分宛(assigneeId一致)か共有プール(未設定)のタスクか */
function forMe(task) {
  if (task.assigneeType !== "ai") return true;
  if (!task.assigneeId) return true;
  return task.assigneeId === ACTOR_ID;
}

/** 浮上日が未来のタスクはまだ着手対象ではない */
function notDeferred(task) {
  if (!task.scheduledDate) return true;
  const today = new Date().toLocaleDateString("sv-SE");
  return task.scheduledDate <= today;
}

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
  assigneeId: z
    .string()
    .optional()
    .describe("担当AIの識別子(例 claude-code:haruki)。空文字で解除、未設定=共有プール"),
  waitingFor: z.string().optional().describe("status=waiting/waiting_ext のとき何を待っているか"),
};

server.registerTool(
  "list_tasks",
  {
    description:
      "タスクを一覧・検索する。view: horizon(未完了すべて=人間のホーム画面と同じ) / today(予定日・期限が今日以前) / inbox(未整理) / due(期限順) / timeline(指定日のタイムブロック+候補)",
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
      "タスクを作成する(デフォルトで inbox に入る)。quick を使うと簡易記法(#タグ due:tomorrow @ai p1 ac:条件)を解釈する。注意: assigneeType=ai は status=todo でないと自動では拾われない(backlogに置くなら scheduledDate で浮上日を設定)",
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
    description:
      "タスクを完了にする。report に「何をしたか・受け入れ条件を満たした根拠」を必ず書くこと(人間の検収の材料になる)。AIによる完了は人間の検収待ちになる",
    inputSchema: {
      id: z.string(),
      report: z.string().optional().describe("完了報告(Markdown可)"),
      actualMin: z.number().int().optional(),
    },
  },
  async ({ id, report, actualMin }) => {
    try {
      const current = await api("GET", `/api/tasks/${id}`);
      if (["done", "archived"].includes(current.task.status)) {
        return asError(new Error("既に完了済みです。報告の追記は add_comment を使ってください"));
      }
      const body = { status: "done" };
      if (actualMin !== undefined) body.actualMin = actualMin;
      const result = await api("PATCH", `/api/tasks/${id}`, body);
      if (report && report.trim()) {
        await api("POST", `/api/tasks/${id}/comments`, { text: `✅ 完了報告\n${report.trim()}` });
      }
      return asResult({ ...result, note: "人間の検収待ちになりました" });
    } catch (err) {
      return asError(err);
    }
  }
);

server.registerTool(
  "claim_task",
  {
    description:
      "タスクの着手を宣言する(作業占有)。24時間で自動失効するほか、doing以外への遷移・担当が人間に戻った時点で自動解除される(明示releaseは不要)。着手前に必ず呼ぶこと",
    inputSchema: { task_id: z.string() },
  },
  async ({ task_id }) => {
    try {
      return asResult(await api("POST", `/api/tasks/${task_id}/claim`));
    } catch (err) {
      return asError(err);
    }
  }
);

server.registerTool(
  "ask_human",
  {
    description:
      "人間の判断が必要なとき、構造化された質問を発行する。タスクは自動で判断待ちになり、回答が付くとTodoに戻る。コメントに質問を埋めるより必ずこちらを使うこと",
    inputSchema: {
      task_id: z.string(),
      question: z.string(),
      options: z.array(z.string()).optional(),
    },
  },
  async ({ task_id, question, options }) => {
    try {
      return asResult(await api("POST", "/api/questions", { taskId: task_id, text: question, options }));
    } catch (err) {
      return asError(err);
    }
  }
);

server.registerTool(
  "get_briefing",
  {
    description:
      "タスク1件の完全な作業指示書(Markdown)。受け入れ条件・過去の質問と回答・検収の差し戻し理由(全文)・前回の完了報告・直近コメントが揃う。着手前に必ず読むこと",
    inputSchema: { task_id: z.string() },
  },
  async ({ task_id }) => {
    try {
      return asResult(await api("GET", `/api/tasks/${task_id}/briefing`));
    } catch (err) {
      return asError(err);
    }
  }
);

server.registerTool(
  "start_session",
  {
    description:
      "セッション開始時に必ず最初に呼ぶ状況同期ツール。AI委任の未着手タスク・差し戻されたタスク(理由付き・最優先)・人間コメントに未応答のタスク・未回答の質問・停滞・検収待ち内訳を返す",
    inputSchema: {},
  },
  async () => {
    try {
      const [tasksRes, questionsRes, reviewRes, radarRes] = await Promise.all([
        api("GET", "/api/tasks?assignee_type=ai&status=todo"),
        api("GET", "/api/questions"),
        api("GET", "/api/review"),
        api("GET", "/api/radar"),
      ]);
      return asResult({
        delegatedTodo: tasksRes.tasks.filter((t) => forMe(t) && notDeferred(t) && !claimedByOther(t)),
        rejected: (radarRes.rejected ?? []).filter((r) => forMe(r.task)),
        needsResponse: (radarRes.needsResponse ?? []).filter((n) => forMe(n.task)),
        openQuestions: questionsRes.questions,
        unreviewedCount: reviewRes.tasks.length,
        unreviewedByOrigin: {
          aiCreated: reviewRes.tasks.filter((t) => t.createdBy?.startsWith("ai:")).length,
          humanCreated: reviewRes.tasks.filter((t) => !t.createdBy?.startsWith("ai:")).length,
        },
        stale: radarRes.stale,
        guide:
          "優先順: 1) rejected(差し戻し理由に対応) 2) needsResponse(人間コメントにadd_commentで返信) 3) delegatedTodo から1件選び claim_task → get_briefing → 着手 4) 迷ったら ask_human 5) 完了は complete_task(report必須)",
      });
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
      "AI に委任済みで未着手のタスク一覧(autopilot 用)。他セッションが作業占有中(claim)のタスクは除外される。着手時は claim_task → get_briefing → update_task で doing に、完了時は complete_task(report付き)",
    inputSchema: {},
  },
  async () => {
    try {
      const res = await api("GET", "/api/tasks?assignee_type=ai&status=todo");
      return asResult({ tasks: res.tasks.filter((t) => forMe(t) && notDeferred(t) && !claimedByOther(t)) });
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
