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
//                   (別のプロジェクトの委任で、毎時作業役を起こしていた)。
//                   持ち場が2つ以上なら、カンマで区切る(例 private,hobby。#821)
//   TODO_HANDOFF    既定 1。0 なら、聞き取りからの引き継ぎ(#1202。voice_handoff)を見ない
//
// 結果は1行の JSON を標準出力に出し、終了コードでも返す
//   0  対応が要るタスクは無い(status: "empty")
//   10 対応が要るタスクがある(status: "work"。items に欄・番号・題名・人間の最新の発言の時刻、sig に見張りの比べる組)
//   2  認証に失敗した(status: "auth_failed")
//   1  それ以外の失敗(status: "error")

const token = process.env.TODO_API_TOKEN;
const base = (process.env.TODO_URL || "https://sumiyoshi-todo.fly.dev").replace(/\/$/, "");
const actor = process.env.TODO_ACTOR || "claude-code:app-dev";
const recentMin = Number(process.env.RECENT_MIN || 90);
const projects = (process.env.TODO_PROJECT || "my-todo-app")
  .split(",")
  .map((p) => p.trim())
  .filter(Boolean);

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
  // peek: 読んだ印を付けずにのぞく(#906)。印を付けると、人間のコメントが届いて1分で「読んだ」になり、
  // 読まずに書くのを断る守り(#879)が効かなくなる。古いサーバーは知らない引数を無視するので、そのまま動く
  const result = await rpc("tools/call", { name: "start_session", arguments: { peek: true } });
  if (result?.isError) throw new Error(`start_session: ${result.content?.[0]?.text ?? "error"}`);
  const view = JSON.parse(result.content[0].text);

  const now = Date.now();
  const items = [];
  const skipped = [];
  // 人間の最新の発言(コメント・回答)の時刻。同じ欄に居続けるタスクへの新しいコメントでも見張りを起こす(#296)
  const heard = (v) => [v?.humanCommentAt, v?.answeredAt, v?.commentAt].filter(Boolean).sort().pop();
  // 返事を待つ人間のコメントの件数(#814)。1件でも出し、前のコメントを読み落とさないようにする
  const count = (v) => v?.commentCount ?? v?.humanCommentCount;
  const push = (bucket, t, v = t) =>
    items.push({ bucket, seq: t?.seq, title: t?.title, ...(heard(v) ? { at: heard(v) } : {}), ...(count(v) ? { comments: count(v) } : {}) });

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
  // 名指しの無いAI委任で、別のプロジェクトの物は、そのプロジェクトのAIが続けるので数えない(#596)。
  // メール由来の Todo が共有プールを通るようになり、別のAIが報告した物の続きでも起きていた。
  // 差し戻しは、自分が前に報告した物なら数える。project を返さない古いサーバーでは、前と同じに全部数える
  // 自分の作業用の子(「自分の名前-札」。#814 の C)が報告した物も、自分の物に数える(#872)
  const mine = (by) => typeof by === "string" && (by === `ai:${actor}` || by.startsWith(`ai:${actor}-`));
  // 人間が「AI に送る」で自分を選んで書いた文のある物(sentToYou)は、持ち場に関わらず数える(#1916)
  const others = (t, v) =>
    !!t && !v?.sentToYou && t.assigneeType === "ai" && !t.assigneeId && typeof t.project === "string" && !projects.includes(t.project) && !mine(v?.reportedBy);
  const skipOther = (bucket, v) => skipped.push({ bucket, seq: v.task?.seq, title: v.task?.title, reason: "other" });
  // 前提待ち(blockedBy)の差し戻しは、前提が終わるまでやり直さないので数えない。
  // 前提が終わると blockedBy が消えて組が変わり、その時に起きる。差し戻しの後に人間が書いた時は数える(#519)
  for (const v of view.rejected ?? []) {
    if (others(v.task, v)) skipOther("rejected", v);
    else if (v.blockedBy?.length && !v.humanCommentAt) skipped.push({ bucket: "rejected", seq: v.task?.seq, title: v.task?.title, reason: "blocked" });
    else push("rejected", v.task, v);
  }
  for (const v of view.answered ?? []) {
    if (others(v.task, v)) skipOther("answered", v);
    else push("answered", v.task, v);
  }
  // 報告待ちへの確認(awaitingReview)は、報告した自分か子の物だけをサーバーが返すので、持ち場で外さない(#872)
  for (const v of view.needsResponse ?? []) {
    if (!v.awaitingReview && others(v.task, v)) skipOther("needsResponse", v);
    else push("needsResponse", v.task, v);
  }
  // 委任は、自分の名指しの物と、名指しの無いこのプロジェクトの物だけ数える
  for (const t of view.delegatedTodo ?? []) {
    if (!(t.assigneeId === actor || (!t.assigneeId && projects.includes(t.project)))) skipped.push({ bucket: "delegatedTodo", seq: t.seq, title: t.title, reason: "other" });
    // 前提待ちの委任は着手しないので数えない(#519)
    else if (t.blockedBy?.length) skipped.push({ bucket: "delegatedTodo", seq: t.seq, title: t.title, reason: "blocked" });
    else push("delegatedTodo", t);
  }

  // 秘書が、止まっているタスクの訳を聞いている(#1754)。answer_secretary で答える
  for (const c of view.consults ?? []) items.push({ bucket: "consults", seq: c.seq, title: `秘書の問い: ${c.title}`, at: c.askedAt });

  // 聞き取りからの引き継ぎ(#1202 その2)。自分宛ての、まだ読んでいない物があれば起こす。
  // 読んだ印は付けない(peek)。宛先の無い AI と、道具の無い古いサーバーは断るので、黙って数えない。TODO_HANDOFF=0 で見ない
  if (process.env.TODO_HANDOFF !== "0") {
    const h = await rpc("tools/call", { name: "voice_handoff", arguments: { peek: true, days: 3 } }).catch(() => null);
    const list = h && !h.isError ? (JSON.parse(h.content?.[0]?.text ?? "{}").handoffs ?? []) : [];
    const unread = list.filter((x) => x.unread);
    if (unread.length > 0)
      items.push({ bucket: "handoff", seq: 0, title: `聞き取りからの引き継ぎ ${unread.map((x) => x.day).join("・")}(voice_handoff で読む)`, at: unread.map((x) => x.createdAt).sort().pop() });
  }

  // 見張り(queue-watch.sh)が前回と比べる組。欄・番号に、人間の最新の発言の時刻を足す
  const sig = items.map((i) => `${i.bucket}:${i.seq}${i.at ? `@${i.at}` : ""}`).sort().join(",");
  done(items.length ? 10 : 0, { status: items.length ? "work" : "empty", items, skipped, sig });
} catch (err) {
  done(1, { status: "error", message: String(err?.message ?? err) });
}
