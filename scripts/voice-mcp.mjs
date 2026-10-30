// 聞き取りAI(#398)が、自分の名前で my-todo の MCP の道具を1回呼ぶ。
// セッションの MCP 接続は .mcp.json の TODO_ACTOR で名前が決まり、聞き取りのセッションでは変えられない。
// そのため、聞き取りAIは道具をこのスクリプトで呼ぶ。依存パッケージは使わない(node だけで動かす)。
//
//   node scripts/voice-mcp.mjs voice_pending '{"limit":3}'
//   node scripts/voice-mcp.mjs create_task '{"title":"区役所に書類を出す","status":"inbox"}'
//   node scripts/voice-mcp.mjs voice_done '{"id":12,"title":"…","summary":"…","task_ids":["…"]}'
//
// 環境変数
//   TODO_API_TOKEN  必須。AIとして接続するトークン
//   TODO_URL        既定 https://sumiyoshi-todo.fly.dev
//   VOICE_ACTOR     既定 claude-code:voice。おすすめAI(#401)は claude-code:suggest にして呼ぶ
//
// 結果の本文を標準出力に出す。道具がエラーを返したら終了コード 1、認証に失敗したら 2

const token = process.env.TODO_API_TOKEN;
const base = (process.env.TODO_URL || "https://sumiyoshi-todo.fly.dev").replace(/\/$/, "");
const actor = process.env.VOICE_ACTOR || "claude-code:voice";
const [name, rawArgs = "{}"] = process.argv.slice(2);

const fail = (code, message) => {
  console.error(message);
  process.exit(code);
};

if (!token) fail(1, "TODO_API_TOKEN がありません");
if (!name) fail(1, "使い方: node scripts/voice-mcp.mjs <道具の名前> '<JSON の引数>'");
let args;
try {
  args = JSON.parse(rawArgs);
} catch {
  fail(1, `引数が JSON として読めません: ${rawArgs}`);
}

const res = await fetch(`${base}/api/mcp`, {
  method: "POST",
  headers: {
    Authorization: `Bearer ${token}`,
    "X-Actor-Id": actor,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  signal: AbortSignal.timeout(60_000),
});
if (res.status === 401 || res.status === 403) fail(2, `認証に失敗しました(HTTP ${res.status})`);
if (!res.ok) fail(1, `HTTP ${res.status}`);
const text = await res.text();
const json = (res.headers.get("content-type") || "").includes("text/event-stream")
  ? JSON.parse(
      text
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trim())
        .filter(Boolean)
        .pop() ?? "null"
    )
  : JSON.parse(text);
if (json?.error) fail(1, json.error.message);
const body = (json?.result?.content ?? []).map((c) => c.text).join("\n");
if (json?.result?.isError) fail(1, body);
console.log(body);
