import { chromium } from "playwright-core";
// #713: タスクの詳細のコメント欄に、画像を貼り付けて添えられる。写真のボタンでも選べる。
// 本文と写真は1回で送り、AIには「📎 写真 N枚を添えました」と届く。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const H = (ai) => (ai ? { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": ai } : { Cookie: COOKIE, "content-type": "application/json" });
const req = async (m, p, b, ai) => { const r = await fetch(B + p, { method: m, headers: H(ai), body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };
const AI = "claude-code:app-dev";

const t = (await req("POST", "/api/tasks", { title: "CP713 画面のずれを直す", status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;
const comments = async () => ((await req("GET", `/api/tasks/${t.id}`)).json?.activity ?? []).filter((a) => a.action === "comment").map((a) => JSON.parse(a.detail).text);
const photosOf = async () => (await req("GET", `/api/tasks/${t.id}/capture`)).json?.attachments ?? [];

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const errors = [];
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
p.on("pageerror", (e) => errors.push(String(e)));
await p.goto(`${B}/tasks/${t.id}`);
const box = p.locator(".comment-box");
await box.locator("textarea").waitFor({ timeout: 10_000 });

// 1色だけの画像は真っ白として断るので(#348)、色の付いた絵を描く
const drawPng = (label) =>
  p.evaluate((text) => {
    const c = document.createElement("canvas");
    c.width = 320;
    c.height = 240;
    const g = c.getContext("2d");
    const grad = g.createLinearGradient(0, 0, 320, 240);
    grad.addColorStop(0, "#4a6cf7");
    grad.addColorStop(1, "#f7c84a");
    g.fillStyle = grad;
    g.fillRect(0, 0, 320, 240);
    g.fillStyle = "#000";
    g.font = "28px sans-serif";
    g.fillText(text, 20, 120);
    return c.toDataURL("image/png");
  }, label);

// 1. 画面のコピーを貼り付ける: 写真の札が出て、本文と一緒に送れる
check("the comment box has a photo button", (await box.getByRole("button", { name: /写真/ }).count()) >= 1);
check("the placeholder says images can be pasted", ((await box.locator("textarea").getAttribute("placeholder")) ?? "").includes("画像・ファイルは貼り付けで添える"));
const pasted = await drawPng("paste");
await box.locator("textarea").focus();
await box.locator("textarea").evaluate(async (el, dataUrl) => {
  const blob = await (await fetch(dataUrl)).blob();
  const dt = new DataTransfer();
  dt.items.add(new File([blob], "shot.png", { type: "image/png" }));
  el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
}, pasted);
await box.locator(".capture-thumb").first().waitFor({ timeout: 10_000 }).catch(() => {});
check("pasting an image adds a thumbnail", (await box.locator(".capture-thumb").count()) === 1);
check("the pasted image does not go into the text", (await box.locator("textarea").inputValue()) === "");
await box.locator("textarea").fill("右の欄がずれています");
await p.screenshot({ path: `${SP}/cp713-paste.png` });
await box.getByRole("button", { name: "送る", exact: true }).click();
await p.locator(".app-toast", { hasText: "写真 1枚を添えて送りました" }).waitFor({ timeout: 15_000 }).catch(() => {});
const c1 = await comments();
check("the comment has the text and the photo note", c1.some((x) => x.startsWith("右の欄がずれています") && x.includes("📎 写真 1枚を添えました")), JSON.stringify(c1));
check("the photo is saved on the task", (await photosOf()).length === 1, String((await photosOf()).length));
check("the box is cleared after sending", (await box.locator("textarea").inputValue()) === "" && (await box.locator(".capture-thumb").count()) === 0);

// 2. 写真のボタンで選ぶ。文が空でも、写真だけで送れる
const png2 = Buffer.from((await drawPng("button")).split(",")[1], "base64");
await box.locator('input[type="file"][accept^="image/*"]').setInputFiles([{ name: "button.png", mimeType: "image/png", buffer: png2 }]);
await box.locator(".capture-thumb").first().waitFor({ timeout: 10_000 }).catch(() => {});
const send = box.getByRole("button", { name: "送る", exact: true });
check("a photo alone enables the send button", await send.isEnabled());
await send.click();
await p.locator(".app-toast", { hasText: "写真 1枚を添えて送りました" }).last().waitFor({ timeout: 15_000 }).catch(() => {});
await p.waitForTimeout(500);
const c2 = await comments();
check("a photo-only comment is sent as the photo note", c2.some((x) => x.startsWith("📎 写真 1枚を添えました")), JSON.stringify(c2));
check("both photos are on the task", (await photosOf()).length === 2, String((await photosOf()).length));

// 3. AIは、指示書で写真の知らせを読める
const md = (await req("GET", `/api/tasks/${t.id}/briefing`, undefined, AI)).json?.markdown ?? "";
check("the AI's briefing shows the photo notes", md.includes("📎 写真 1枚を添えました(get_attachments で from=1 から読む)") && md.includes("from=2"), md.slice(0, 300));

// 4. 文字だけのコメントは、今までどおり送れる
await box.locator("textarea").fill("文字だけの返事");
await box.getByRole("button", { name: "送る", exact: true }).click();
await p.waitForTimeout(800);
check("a text-only comment still works", (await comments()).includes("文字だけの返事"));

check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
