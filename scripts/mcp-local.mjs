// 手元のパソコンで動かしている my-todo を、同じパソコンの Claude Desktop につなぐ(#1825)。
// Claude Desktop の設定ファイルに書けるのは、プログラムを起動する形だけで、http://localhost の住所は書けない。
// そこで、このスクリプトが間に入り、届いた物をそのまま手元の /api/mcp へ渡す。依存パッケージは使わない(node だけで動かす)。
//
// Claude Desktop の設定(claude_desktop_config.json)に書く物:
//   { "mcpServers": { "my-todo": { "command": "node", "args": ["(置き場所)/my-todo-app/scripts/mcp-local.mjs"] } } }
//
// 鍵(API_TOKEN)は、my-todo の .env.local から読む。設定ファイルには書かない。
//
// 環境変数(どれも省ける)
//   TODO_URL        既定 http://localhost:3000。ほかのパソコンの my-todo は https だけ(鍵を平文で流さないため)
//   TODO_ACTOR      既定 claude-desktop。履歴に出る名前
//   TODO_API_TOKEN  .env.local の API_TOKEN の代わりに使う鍵

import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

for (const name of ["../.env.local", "../.env"]) {
  const file = fileURLToPath(new URL(name, import.meta.url));
  if (existsSync(file)) process.loadEnvFile(file);
}
const base = (process.env.TODO_URL || "http://localhost:3000").replace(/\/$/, "");
const token = process.env.TODO_API_TOKEN || process.env.API_TOKEN;
const actor = process.env.TODO_ACTOR || "claude-desktop";

// 標準出力は、Claude Desktop とのやり取りだけに使う。人間に見せる物は標準エラーへ(Claude Desktop の記録に残る)
const stop = (message) => {
  console.error(`my-todo: ${message}`);
  process.exit(1);
};
const host = URL.canParse(base) ? new URL(base) : stop(`TODO_URL が読めません: ${base}`);
if (host.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(host.hostname)) stop("このパソコンの外の my-todo には、https でつないでください");
if (!token) stop("鍵がありません。my-todo の .env.local に API_TOKEN を書いてください");

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
let session;
let version;

/** 返事は、JSON 1つか、流れる形(text/event-stream)のどちらかで来る */
function messages(type, text) {
  if (!type.includes("text/event-stream")) return text.trim() ? [JSON.parse(text)] : [];
  return text
    .split(/\r?\n\r?\n/)
    .map((block) =>
      block
        .split(/\r?\n/)
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trim())
        .join("\n")
    )
    .filter(Boolean)
    .map((data) => JSON.parse(data));
}

async function forward(line) {
  const asked = JSON.parse(line);
  // 返事の要らない知らせ(id が無い)は、失敗しても返さない
  const failed = (message) => (asked.id === undefined ? console.error(`my-todo: ${message}`) : send({ jsonrpc: "2.0", id: asked.id, error: { code: -32000, message } }));
  let res;
  try {
    res = await fetch(`${base}/api/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "x-actor-id": actor,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(session ? { "mcp-session-id": session } : {}),
        ...(version ? { "mcp-protocol-version": version } : {}),
      },
      body: line,
    });
  } catch {
    return failed(`${base} の my-todo が動いていません。my-todo を起動してから、もう一度頼んでください`);
  }
  if (res.status === 401) return failed("鍵が合いません。my-todo の .env.local の API_TOKEN を確かめ、my-todo と Claude Desktop を起動し直してください");
  session = res.headers.get("mcp-session-id") ?? session;
  const text = await res.text();
  try {
    for (const m of messages(res.headers.get("content-type") ?? "", text)) {
      if (asked.method === "initialize" && m.result?.protocolVersion) version = m.result.protocolVersion;
      send(m);
    }
  } catch {
    return failed(`my-todo の返事が読めませんでした(${res.status})`);
  }
}

// 初めのやり取り(initialize)が終わるまでは、次を送らない。版の番号を付けて送るため
let first = null;
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  await first;
  const run = forward(line).catch((e) => console.error(`my-todo: ${e instanceof Error ? e.message : e}`));
  first ??= run;
}
