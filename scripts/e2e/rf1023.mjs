import { chromium } from "playwright-core";
// #1023: 開いている詳細に、別の所(AI・ほかの端末)での変更を入れる。書きかけは残す。scripts/e2e/run.sh から起動する
// - 欄を直した後でも、ほかの欄の変更と、AI のコメントが出る(画面に戻った時はすぐ、そうでなくても15秒ごと)
// - 書いている途中のコメントは消えない
// - 書きかけの欄が、別の所でも変わったら、書きかけを残して知らせる
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const H = { Cookie: COOKIE, "content-type": "application/json", origin: B };
const req = async (m, p, b) => { const r = await fetch(B + p, { method: m, headers: H, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };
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
const BIZ = "claude-code:haruki";
const t = (await req("POST", "/api/tasks", { title: "RF1023 見積もり", status: "todo", description: "最初の説明", assigneeType: "ai", assigneeId: BIZ })).json.task;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Tokyo" });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(B + "/todo");
  await p.waitForTimeout(800);
  await p.evaluate((tid) => window.dispatchEvent(new CustomEvent("todo:open-task", { detail: { id: tid } })), t.id);
  await p.locator(".task-modal .modal-head").waitFor({ timeout: 10_000 });
  await p.waitForTimeout(900);
  const title = p.locator(".task-modal .title-input");
  const desc = p.locator(".task-modal .desc-render");
  const draft = p.locator(".task-modal .comment-box textarea");
  const comments = () => p.locator(".task-modal .comments").textContent();
  const focusBack = () => p.evaluate(() => window.dispatchEvent(new Event("focus")));

  // 1. 題名を直して保存した後に、別の所で説明が変わり、AI がコメントした
  await title.fill("RF1023 自分で直した題名");
  await p.waitForTimeout(1500);
  await draft.fill("書いている途中のコメント");
  await req("PATCH", `/api/tasks/${t.id}`, { description: "別の所で直した説明" });
  await mcp(BIZ, "add_comment", { id: t.id, text: "RF1023 AIの返事です" });
  await focusBack();
  await p.waitForTimeout(1500);
  check("1 画面に戻ると、別の所で直した説明が出る", ((await desc.textContent()) ?? "").includes("別の所で直した説明"), (await desc.textContent()) ?? "");
  check("1 AI のコメントが出る", ((await comments()) ?? "").includes("RF1023 AIの返事です"));
  check("1 自分で直した題名は残る", (await title.inputValue()) === "RF1023 自分で直した題名", await title.inputValue());
  check("1 書いている途中のコメントは残る", (await draft.inputValue()) === "書いている途中のコメント", await draft.inputValue());
  const s1 = (await req("GET", `/api/tasks/${t.id}`)).json.task;
  check("1 入れた値を送り返さない(台帳は別の所の説明のまま)", s1.description === "別の所で直した説明" && s1.title === "RF1023 自分で直した題名", JSON.stringify([s1.title, s1.description]));

  // 2. 画面に戻らなくても、15秒ごとに読み直す。前に入れた欄が、もう一度変わっても入る(書きかけと取り違えない)
  await mcp(BIZ, "add_comment", { id: t.id, text: "RF1023 2つ目の返事" });
  await req("PATCH", `/api/tasks/${t.id}`, { description: "15秒の内に、もう一度直した説明" });
  await p.locator(".task-modal .comments", { hasText: "RF1023 2つ目の返事" }).waitFor({ timeout: 20_000 }).catch(() => {});
  await p.waitForTimeout(300);
  check("2 15秒の内に、新しいコメントが出る", ((await comments()) ?? "").includes("RF1023 2つ目の返事"));
  check("2 前に入れた説明が、もう一度変わっても入る", ((await desc.textContent()) ?? "").includes("15秒の内に、もう一度直した説明"), (await desc.textContent()) ?? "");
  check("2 重なりの知らせは出ない", (await p.locator(".app-toast", { hasText: "書きかけを残しています" }).count()) === 0);
  check("2 書いている途中のコメントは、まだ残る", (await draft.inputValue()) === "書いている途中のコメント");

  // 3. 説明を書いている途中で、別の所でも説明が変わった: 書きかけを残して知らせ、保存すると書きかけになる
  await desc.click();
  const input = p.locator(".task-modal .desc-input");
  await input.fill("あなたの書きかけの説明");
  await req("PATCH", `/api/tasks/${t.id}`, { description: "別の所で、もう一度直した説明" });
  await focusBack();
  const note = p.locator(".app-toast", { hasText: "書きかけを残しています" });
  await note.waitFor({ timeout: 3000 }).catch(() => {});
  check("3 書きかけが重なったと知らせる", (await note.count()) === 1 && ((await note.textContent()) ?? "").includes("「説明」"), (await note.textContent().catch(() => "")) ?? "");
  check("3 書きかけの説明は残る", (await input.inputValue()) === "あなたの書きかけの説明", await input.inputValue());
  await p.waitForTimeout(1500);
  const s3 = (await req("GET", `/api/tasks/${t.id}`)).json.task;
  check("3 保存すると、書きかけの説明になる", s3.description === "あなたの書きかけの説明", s3.description);
  await p.screenshot({ path: `${SP}/rf1023-pc.png` });
  await ctx.close();
} finally {
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" / "));
console.log(fail === 0 ? "ALL PASS" : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
