#!/usr/bin/env node
/**
 * my-todo-app の MCP サーバ（stdio / 依存ゼロ）
 *
 * 設計方針: このアプリのタスクのフィールド名を決め打ちしない。
 * REST API への薄い通し窓として作り、本文は呼び出し側がそのまま渡す。
 * 相手のスキーマを推測して固めるより、todo_probe で実物を見てから
 * 使う方が壊れにくい（スキーマは向こうの都合で変わるが、HTTPは変わらない）。
 *
 * 環境変数:
 *   TODO_API_URL    例 https://sumiyoshi-todo.fly.dev
 *   TODO_API_TOKEN  Bearer トークン
 *   TODO_ACTOR_ID   監査用の呼び出し元識別子（任意）
 */

const BASE = (process.env.TODO_API_URL || "").replace(/\/+$/, "");
const TOKEN = process.env.TODO_API_TOKEN || "";
const ACTOR = process.env.TODO_ACTOR_ID || "claude-code";
const NAME = "my-todo";
const VERSION = "0.1.0";

if (!BASE) fail("TODO_API_URL が未設定です");
if (!TOKEN) fail("TODO_API_TOKEN が未設定です");

function fail(msg) {
  process.stderr.write(`[${NAME}] ${msg}\n`);
  process.exit(1);
}

async function api(method, path, body) {
  const url = `${BASE}${path}`;
  const headers = {
    Authorization: `Bearer ${TOKEN}`,
    Accept: "application/json",
    "X-Actor-Id": ACTOR,
  };
  if (body !== undefined) headers["Content-Type"] = "application/json";

  const res = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });

  const text = await res.text();
  let parsed;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text; // JSONでない応答（HTMLエラーページなど）はそのまま見せる
  }

  if (!res.ok) {
    // 失敗を握り潰さない。何が返ってきたかを呼び出し側に見せる
    const hint =
      res.status === 401
        ? "（TODO_API_TOKEN が無効か期限切れの可能性）"
        : res.status === 404
        ? "（そのパスは存在しない。todo_probe でルートを確認）"
        : "";
    throw new Error(
      `${method} ${path} → HTTP ${res.status} ${hint}\n${
        typeof parsed === "string" ? parsed.slice(0, 500) : JSON.stringify(parsed)
      }`
    );
  }
  return parsed;
}

function qs(params) {
  if (!params || Object.keys(params).length === 0) return "";
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) u.append(k, String(v));
  }
  const s = u.toString();
  return s ? `?${s}` : "";
}

const OBJ = { type: "object", additionalProperties: true };

const TOOLS = [
  {
    name: "todo_probe",
    description:
      "APIの実際の形を調べる。候補パスにGETして、生きているルートと返ってくるJSONの構造（キー名）を報告する。フィールド名が分からない時に最初に使う。",
    inputSchema: {
      type: "object",
      properties: {
        paths: {
          type: "array",
          items: { type: "string" },
          description: "調べるパス。省略時は既定の候補を試す",
        },
      },
    },
  },
  {
    name: "todo_list",
    description: "タスク一覧を取得する。query にフィルタをそのまま渡せる（例 {status:'open'}）。",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "既定 /api/tasks" },
        query: OBJ,
      },
    },
  },
  {
    name: "todo_get",
    description: "タスクを1件取得する。",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" }, path: { type: "string" } },
      required: ["id"],
    },
  },
  {
    name: "todo_create",
    description: "タスクを作る。body はAPIのスキーマにそのまま渡される（todo_probe で確認してから使う）。",
    inputSchema: {
      type: "object",
      properties: { body: OBJ, path: { type: "string" } },
      required: ["body"],
    },
  },
  {
    name: "todo_update",
    description: "タスクを更新する（完了にする場合もこれ）。body はそのまま渡される。",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        body: OBJ,
        method: { type: "string", description: "既定 PATCH。APIが PUT ならこちらを指定" },
        path: { type: "string" },
      },
      required: ["id", "body"],
    },
  },
  {
    name: "todo_delete",
    description: "タスクを消す。取り消せないので、消す前に todo_get で中身を確認すること。",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" }, path: { type: "string" } },
      required: ["id"],
    },
  },
];

const PROBE_DEFAULT = [
  "/api/tasks",
  "/api/tasks?limit=1",
  "/api/lists",
  "/api/projects",
  "/api/me",
  "/api/tags",
];

function shapeOf(v, depth = 0) {
  if (v === null) return "null";
  if (Array.isArray(v))
    return v.length ? `[${shapeOf(v[0], depth + 1)}] (${v.length}件)` : "[]";
  if (typeof v === "object") {
    if (depth > 2) return "{…}";
    return `{ ${Object.entries(v)
      .map(([k, val]) => `${k}: ${shapeOf(val, depth + 1)}`)
      .join(", ")} }`;
  }
  return typeof v;
}

async function callTool(name, args = {}) {
  switch (name) {
    case "todo_probe": {
      const paths = args.paths?.length ? args.paths : PROBE_DEFAULT;
      const lines = [];
      for (const p of paths) {
        try {
          const r = await api("GET", p);
          lines.push(`✅ GET ${p}\n   形: ${shapeOf(r)}`);
        } catch (e) {
          lines.push(`❌ GET ${p}\n   ${String(e.message).split("\n")[0]}`);
        }
      }
      return lines.join("\n");
    }
    case "todo_list":
      return await api("GET", (args.path || "/api/tasks") + qs(args.query));
    case "todo_get":
      return await api("GET", `${args.path || "/api/tasks"}/${encodeURIComponent(args.id)}`);
    case "todo_create":
      return await api("POST", args.path || "/api/tasks", args.body);
    case "todo_update":
      return await api(
        (args.method || "PATCH").toUpperCase(),
        `${args.path || "/api/tasks"}/${encodeURIComponent(args.id)}`,
        args.body
      );
    case "todo_delete":
      return await api("DELETE", `${args.path || "/api/tasks"}/${encodeURIComponent(args.id)}`);
    default:
      throw new Error(`未知のツール: ${name}`);
  }
}

// ---- MCP (JSON-RPC 2.0 over stdio) ----

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

async function handle(req) {
  const { id, method, params } = req;
  if (method === "initialize") {
    return {
      protocolVersion: params?.protocolVersion || "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: NAME, version: VERSION },
    };
  }
  if (method === "tools/list") return { tools: TOOLS };
  if (method === "tools/call") {
    try {
      const out = await callTool(params?.name, params?.arguments || {});
      return {
        content: [
          { type: "text", text: typeof out === "string" ? out : JSON.stringify(out, null, 2) },
        ],
      };
    } catch (e) {
      return { content: [{ type: "text", text: `エラー: ${e.message}` }], isError: true };
    }
  }
  if (method === "ping") return {};
  const err = new Error(`未対応のメソッド: ${method}`);
  err.code = -32601;
  throw err;
}

let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    let req;
    try {
      req = JSON.parse(line);
    } catch {
      continue;
    }
    handle(req)
      .then((result) => {
        if (req.id !== undefined) send({ jsonrpc: "2.0", id: req.id, result });
      })
      .catch((e) => {
        if (req.id !== undefined)
          send({ jsonrpc: "2.0", id: req.id, error: { code: e.code || -32603, message: e.message } });
      });
  }
});
