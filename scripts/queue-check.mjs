// AIの作業キューに、対応が要るタスクがあるかだけを確かめる(定期チェックの見張り役が使う)。
// 依存パッケージは使わない(npm install せずに node だけで動かす)。データベースは読むだけで書かない。
//
//   TODO_API_TOKEN=... node scripts/queue-check.mjs
//
// 環境変数
//   TODO_API_TOKEN  必須。AIとして接続するトークン
//   TODO_URL        既定 https://sumiyoshi-todo.fly.dev
//   TODO_ACTOR      既定 claude-code:app-dev(作業役と同じ名前で見る)
//   RECENT_MIN      既定 90。占有がこの分数以内の作業中は、別の回が作業中とみなして数えない
//   TODO_PROJECT    既定 my-todo-app。名指しの無い委任(共有プール)は、このプロジェクトの物だけ数える
//                   (別のプロジェクトの委任で、毎時作業役を起こしていた)
//   RENSHU_API_TOKEN 練習帳(#253)のセッション用の鍵。渡すと、練習帳の仕事(問い・「なぜ」・返り)も見る(欄 renshu)。
//                   練習の中身は my-todo に置かないので、練習帳に直接聞く。中身は受け取らず、日付と仕事の種類だけ見る
//   RENSHU_URL      既定 https://sumiyoshi-renshu.fly.dev
//
// 結果は1行の JSON を標準出力に出し、終了コードでも返す
//   0  対応が要るタスクは無い(status: "empty")
//   10 対応が要るタスクがある(status: "work"。items に欄・番号・題名)
//   2  認証に失敗した(status: "auth_failed")
//   1  それ以外の失敗(status: "error")

const token = process.env.TODO_API_TOKEN;
const base = (process.env.TODO_URL || "https://sumiyoshi-todo.fly.dev").replace(/\/$/, "");
const actor = process.env.TODO_ACTOR || "claude-code:app-dev";
const recentMin = Number(process.env.RECENT_MIN || 90);
const project = process.env.TODO_PROJECT || "my-todo-app";
const renshuToken = process.env.RENSHU_API_TOKEN;
const renshuBase = (process.env.RENSHU_URL || "https://sumiyoshi-renshu.fly.dev").replace(/\/$/, "");
const RENSHU_TITLE = { question: "練習帳: 問いを用意する", why: "練習帳: 「なぜ」を返す", feedback: "練習帳: 返りを書く" };

const done = (code, body) => {
  console.log(JSON.stringify(body));
  process.exit(code);
};

if (!token) done(1, { status: "error", message: "TODO_API_TOKEN がありません" });

let sessionId;
let nextId = 1;

/** MCP の JSON-RPC を1回送る。応答は JSON と SSE のどちらでも読む */
async function rpc(method, params) {
  const res = await fetch(`${base}/api/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "X-Actor-Id": actor,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(sessionId ? { "mcp-session-id": sessionId } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
    signal: AbortSignal.timeout(30_000),
  });
  if (res.status === 401 || res.status === 403) done(2, { status: "auth_failed", http: res.status });
  if (!res.ok) throw new Error(`${method}: HTTP ${res.status}`);
  sessionId = res.headers.get("mcp-session-id") || sessionId;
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
  if (json?.error) throw new Error(`${method}: ${json.error.message}`);
  return json?.result;
}

try {
  await rpc("initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "queue-check", version: "1" },
  });
  const result = await rpc("tools/call", { name: "start_session", arguments: {} });
  if (result?.isError) throw new Error(`start_session: ${result.content?.[0]?.text ?? "error"}`);
  const view = JSON.parse(result.content[0].text);

  const now = Date.now();
  const items = [];
  const skipped = [];
  const push = (bucket, t) => items.push({ bucket, seq: t?.seq, title: t?.title });

  for (const t of view.inProgress ?? []) {
    const at = Date.parse(t.claimedAt ?? "");
    // 作業中に届いた人間の指示・回答・差し戻しは、占有が新しくても数える(1分見張りが見落とさないように)
    const has = (x) => (Array.isArray(x) ? x.length > 0 : Boolean(x));
    const fromHuman = ["humanComment", "humanComments", "answer", "answers", "rejection", "changedFields", "humanStarted", "earlierInstructions", "archiveRequested"].some((k) =>
      has(t[k])
    );
    if (!fromHuman && Number.isFinite(at) && now - at < recentMin * 60_000) skipped.push({ bucket: "inProgress", seq: t.seq, title: t.title });
    else push("inProgress", t);
  }
  for (const v of view.rejected ?? []) push("rejected", v.task);
  for (const v of view.answered ?? []) push("answered", v.task);
  for (const v of view.needsResponse ?? []) push("needsResponse", v.task);
  // 委任は、自分の名指しの物と、名指しの無いこのプロジェクトの物だけ数える
  for (const t of view.delegatedTodo ?? []) {
    if (t.assigneeId === actor || (!t.assigneeId && t.project === project)) push("delegatedTodo", t);
    else skipped.push({ bucket: "delegatedTodo", seq: t.seq, title: t.title, reason: "other" });
  }

  // 練習帳(#253)。見られない時は練習帳だけ飛ばし、my-todo の仕事は今までどおり返す
  if (renshuToken) {
    try {
      const r = await fetch(`${renshuBase}/api/agent/pending`, { headers: { Authorization: `Bearer ${renshuToken}` }, signal: AbortSignal.timeout(30_000) });
      if (!r.ok) skipped.push({ bucket: "renshu", reason: `HTTP ${r.status}` });
      else for (const p of (await r.json()).items ?? []) items.push({ bucket: "renshu", seq: `${p.date}/${p.kind}`, title: RENSHU_TITLE[p.kind] ?? `練習帳: ${p.kind}` });
    } catch (err) {
      skipped.push({ bucket: "renshu", reason: String(err?.message ?? err) });
    }
  }

  done(items.length ? 10 : 0, { status: items.length ? "work" : "empty", items, skipped });
} catch (err) {
  done(1, { status: "error", message: String(err?.message ?? err) });
}
