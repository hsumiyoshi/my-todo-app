import { chromium } from "playwright-core";
// #814: AI たちの運び方(B: 返事を待つコメントを件数つきで全部渡す・C: 作業用の子のセッション・D: 返事の遅れを AI の画面に出す)。
// scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];

const DEV = "claude-code:app-dev";
const mcp = async (actor, name, args) => {
  const text = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": actor, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  const res = JSON.parse(line.slice(5)).result;
  return res.isError ? { error: res.content[0].text } : JSON.parse(res.content[0].text);
};

// 人間として送る(画面と同じクッキーで。AI の鍵で送ると、AI の起票になる)
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const human = async (method, path, data) =>
  (await fetch(B + path, { method, headers: { "content-type": "application/json", cookie: COOKIE, origin: B }, body: data ? JSON.stringify(data) : undefined })).json();
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });

// 人間が開発AI に頼み、開発AI が受け取った後に、人間が2件続けて書く
const { task } = await human("POST", "/api/tasks", { title: "AI814 返事を待つ依頼", status: "todo", assigneeType: "ai", assigneeId: DEV });
await mcp(DEV, "add_comment", { id: task.id, text: "受け取りました" });
await human("POST", `/api/tasks/${task.id}/comments`, { text: "一つ目の指示" });
await human("POST", `/api/tasks/${task.id}/comments`, { text: "二つ目の指示" });

// B: 返事を待つコメントの全部と件数
const s1 = await mcp(DEV, "start_session", {});
const nr = s1.needsResponse?.find((n) => n.task.id === task.id);
check("B: all waiting comments with the count", JSON.stringify(nr?.comments) === JSON.stringify(["一つ目の指示", "二つ目の指示"]) && nr?.commentCount === 2, JSON.stringify(nr).slice(0, 200));

// D: AI の画面の列に、返事待ちの件数が出る
const p = await ctx.newPage();
p.on("pageerror", (e) => errors.push(String(e)));
await p.goto(`${B}/ai`);
const col = p.locator(`section.ai-col:has(#ai-thread-${task.id})`);
await col.waitFor({ timeout: 15_000 });
const wait = col.locator(".ai-col-wait");
check("D: the AI column shows the reply waiting count", (await wait.count()) === 1 && ((await wait.textContent()) ?? "").includes("返事待ち 1件"), await wait.textContent().catch(() => ""));
await p.screenshot({ path: `${SP}/ai814-wait.png` });

// C: 作業用の子のセッション(親の名前-札)が着手する。受付の start_session に出て、画面は親の呼び名に札を添える
const claimed = await mcp(`${DEV}-work`, "claim_task", { task_id: task.id });
check("C: a child session claims the parent's task", claimed.claimed === true, JSON.stringify(claimed).slice(0, 160));
// #879: 子は人間の2件をまだ読んでいない。読まずに書くと断り、届いたコメントを見せる。見た後の書き直しは通る
const refused = await mcp(`${DEV}-work`, "add_comment", { id: task.id, text: "作業用のセッションで進めます" });
check("#879: an unread human comment blocks the comment and is shown", (refused.error ?? "").includes("一つ目の指示") && (refused.error ?? "").includes("二つ目の指示"), JSON.stringify(refused).slice(0, 160));
const resent = await mcp(`${DEV}-work`, "add_comment", { id: task.id, text: "作業用のセッションで進めます" });
check("#879: the rewrite after seeing them goes through", resent.ok === true, JSON.stringify(resent).slice(0, 160));
const s2 = await mcp(DEV, "start_session", {});
check("C: the parent sees the task in workers", (s2.workers ?? []).some((w) => w.seq === task.seq && w.claimedBy === `ai:${DEV}-work`), JSON.stringify(s2.workers));
await p.goto(`${B}/tasks/${task.id}`);
const card = p.locator(".comment-card", { hasText: "作業用のセッションで進めます" });
await card.waitFor({ timeout: 10_000 });
check("C: the child's comment shows the parent's name with the tag", ((await card.locator(".actor-badge").textContent()) ?? "") === "開発AI(work)", await card.locator(".actor-badge").textContent());

// D: 返したら、返事待ちは消える
await p.goto(`${B}/ai`);
await col.waitFor({ timeout: 15_000 });
check("D: the waiting count goes away after the reply", (await col.locator(".ai-col-wait").count()) === 0);
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
