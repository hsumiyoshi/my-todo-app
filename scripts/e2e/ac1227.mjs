import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { chromium } from "playwright-core";
// E2E: AI が変えた物(#1227)。AI が人間のタスクと日の注記に、足した・変えた・消した物を並べる。scripts/e2e/run.sh から起動する
// - AI(事業AI)が MCP で、人間のタスクを足す・予定日を動かす・注記を足す
// - AI の画面の上に「AI が変えた物(N)」。押すと一覧。「見た」で外れ、「見た物も出す」で戻る
// - 「AI に一言」を書くと、その AI の start_session の lessons に出る。「消す」は画面の中で確かめてから消す
// - スマホの幅で、横にはみ出さない
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];

const login = await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const H = (ai) => (ai ? { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": ai } : { Cookie: COOKIE, "content-type": "application/json" });
const req = async (m, p, b, ai) => { const r = await fetch(B + p, { method: m, headers: H(ai), body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };
const day = (n) => new Date(Date.now() + n * 86_400_000).toLocaleDateString("sv-SE");
const md = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

const AI = "claude-code:haruki"; // 事業AI(呼び名の既定がある)
const tr = new StreamableHTTPClientTransport(new URL(`${B}/api/mcp`), { requestInit: { headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": AI } } });
const mcp = new Client({ name: "ac1227", version: "1" });
await mcp.connect(tr);
const call = async (name, args = {}) => { const r = await mcp.callTool({ name, arguments: args }); return { err: r.isError, json: (() => { try { return JSON.parse(r.content[0].text); } catch { return null; } })(), text: r.content[0].text }; };

// 種まき: 人間のタスク(人間が作った物)と、AI が足した物
const D1 = day(1);
const D2 = day(2);
const mine = (await req("POST", "/api/tasks", { title: "AC1227 書類を出す", status: "todo", assigneeType: "human", scheduledDate: D1 })).json.task;
const added = await call("create_task", { title: "AC1227 歯医者の予約", status: "inbox", steps: ["歯医者に電話して予約を取る"] });
check("the AI adds a human task", !added.err && added.json?.task?.assigneeType === "human", added.text.slice(0, 200));
const moved = await call("update_task", { id: mine.id, scheduledDate: D2 });
check("the AI moves the scheduled date of a human task", !moved.err, moved.text.slice(0, 200));
const note = await call("add_day_note", { date: D2, label: "AC1227 打ち合わせ" });
check("the AI adds a day note", !note.err && note.json?.day?.id, note.text.slice(0, 200));
// AI の担当(AI 自身の仕事)とコメントは載らない
const own = await call("create_task", { title: "AC1227 AIの仕事", status: "todo", assigneeType: "ai" });
await call("add_comment", { id: mine.id, text: "AC1227 予定を動かしました" });

const list = (await req("GET", "/api/ai-changes")).json;
const mineItems = list.items.filter((i) => /AC1227/.test(i.title));
check(
  "the list has the three changes, newest first",
  JSON.stringify(mineItems.map((i) => i.kind)) === JSON.stringify(["note_add", "task_change", "task_add"]),
  JSON.stringify(mineItems.map((i) => [i.kind, i.title]))
);
check("the AI's own task is not listed", !list.items.some((i) => i.taskId === own.json?.task?.id));
const change = mineItems.find((i) => i.kind === "task_change");
check("the change keeps before and after", change && change.before?.scheduledDate === D1 && change.after?.scheduledDate === D2, JSON.stringify(change));
check("an AI key cannot read the list", (await req("GET", "/api/ai-changes", undefined, AI)).status === 403);
const unseen = list.unseen;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
p.on("pageerror", (e) => errors.push(String(e)));

// AI の画面の上に「AI が変えた物(N)」
await p.goto(`${B}/ai`);
const link = p.locator("a.ai-changes-link");
await link.waitFor({ timeout: 15_000 });
await p.waitForFunction(() => /\(\d+\)/.test(document.querySelector("a.ai-changes-link")?.textContent ?? ""), null, { timeout: 10_000 });
check("the AI screen links to the list with the unseen count", (await link.textContent()) === `AI が変えた物(${unseen})`, await link.textContent());
await link.click();
await p.waitForURL(/\/ai\/changes$/);
await p.locator(".aic-row").first().waitFor({ timeout: 15_000 });
check("the page is titled", (await p.locator("h1.view-title").textContent()) === "AI が変えた物");

const row = (text) => p.locator(".aic-row", { hasText: text });
const addRow = row("「AC1227 歯医者の予約」を足した");
const changeRow = row(`の予定日を ${md(D1)} → ${md(D2)} にした`);
const noteRow = row(`${md(D2)} に注記『AC1227 打ち合わせ』を足した`);
check("each change is one plain sentence", (await addRow.count()) === 1 && (await changeRow.count()) === 1 && (await noteRow.count()) === 1);
check("the row shows the AI's name", ((await changeRow.locator(".aic-who").textContent()) ?? "") === "事業AI");
check(
  "a task row has seen, fix, delete and a note for the AI",
  JSON.stringify(await addRow.locator(".aic-actions button").allTextContents()) === JSON.stringify(["見た", "直す", "消す", "AI に一言"]),
  JSON.stringify(await addRow.locator(".aic-actions button").allTextContents())
);
check(
  "a changed task cannot be deleted from here (it is yours)",
  JSON.stringify(await changeRow.locator(".aic-actions button").allTextContents()) === JSON.stringify(["見た", "直す", "AI に一言"]),
  JSON.stringify(await changeRow.locator(".aic-actions button").allTextContents())
);

await p.screenshot({ path: new URL("./out/ac1227-pc.png", import.meta.url).pathname });
// 見た: 既定の一覧から外れる。「見た物も出す」で戻る
await addRow.getByRole("button", { name: "見た" }).click();
await addRow.waitFor({ state: "detached", timeout: 10_000 });
check("seen rows leave the list", (await addRow.count()) === 0);
await p.getByRole("button", { name: "見た物も出す" }).click();
await addRow.waitFor({ timeout: 10_000 });
check("show seen brings it back with a mark", ((await addRow.locator(".aic-seen").textContent()) ?? "") === "見た");
await p.getByRole("button", { name: "見た物も出す" }).click();
await addRow.waitFor({ state: "detached", timeout: 10_000 });

// AI に一言: 書いて保存すると行に出て、その AI の start_session の lessons に入る
await changeRow.getByRole("button", { name: "AI に一言" }).click();
const box = changeRow.locator("textarea.aic-textarea");
await box.fill("人間が決めた予定日は、動かす前に聞いてください");
check("the counter shows the length", ((await changeRow.locator(".aic-count").textContent()) ?? "") === "23/300", await changeRow.locator(".aic-count").textContent());
await changeRow.getByRole("button", { name: "保存" }).click();
await changeRow.locator(".aic-note-text").waitFor({ timeout: 10_000 });
check("the note shows on the row", ((await changeRow.locator(".aic-note-text").textContent()) ?? "") === "人間が決めた予定日は、動かす前に聞いてください");
const s1 = await call("start_session");
const lesson = s1.json?.lessons?.[0];
check(
  "the AI reads the note in start_session",
  lesson?.note === "人間が決めた予定日は、動かす前に聞いてください" && lesson.what.includes("AC1227 書類を出す") && lesson.what.includes("予定日"),
  JSON.stringify(s1.json?.lessons)
);
const peek = await call("start_session", { peek: true });
check("the watcher's peek does not carry lessons", peek.json && !("lessons" in peek.json));

// 直す: タスクの窓を開く
await changeRow.getByRole("button", { name: "直す" }).click();
await p.locator(".modal-panel").waitFor({ timeout: 10_000 });
// 窓の枠は、タスクの中身より先に出る。題の欄に中身が入るまで待ってから読む(枠が出た瞬間に読むと、欄がまだ無かった)
await p.waitForFunction(() => !!document.querySelector(".modal-panel .title-input")?.value, null, { timeout: 10_000 }).catch(() => null);
const title = await p.locator(".modal-panel input, .modal-panel textarea").evaluateAll((els) => els.map((e) => e.value));
check("fix opens the task", title.includes("AC1227 書類を出す"), JSON.stringify(title.slice(0, 3)));
await p.keyboard.press("Escape");
await p.locator(".modal-panel").waitFor({ state: "detached", timeout: 10_000 });

// 消す: 画面の中で確かめてから、注記を消す
await noteRow.getByRole("button", { name: "消す" }).click();
const confirm = noteRow.locator(".aic-confirm");
check("delete asks first, inside the page", ((await confirm.textContent()) ?? "").includes("この注記を消しますか"));
await confirm.getByRole("button", { name: "やめる" }).click();
check("cancel keeps the note", (await noteRow.locator(".aic-confirm").count()) === 0);
await noteRow.getByRole("button", { name: "消す" }).click();
await noteRow.locator(".aic-confirm").getByRole("button", { name: "消す" }).click();
await noteRow.waitFor({ state: "detached", timeout: 10_000 });
const days = (await req("GET", `/api/days?from=${D2}&to=${D2}`)).json.days;
check("the note is deleted", !days.some((d) => d.label === "AC1227 打ち合わせ"), JSON.stringify(days));

// 一言を消すと、AI はもう読まない
await changeRow.getByRole("button", { name: "一言を消す" }).click();
await changeRow.locator(".aic-note").waitFor({ state: "detached", timeout: 10_000 });
const s2 = await call("start_session");
check("a deleted note is no longer read", !(s2.json?.lessons ?? []).some((l) => l.note.includes("動かす前に聞いて")), JSON.stringify(s2.json?.lessons));

// AI の画面の数も減る(歯医者と注記を見た)
await p.goto(`${B}/ai`);
await p.waitForFunction(() => /\(\d+\)/.test(document.querySelector("a.ai-changes-link")?.textContent ?? ""), null, { timeout: 10_000 });
const after = (await req("GET", "/api/ai-changes/count")).json.unseen;
check("the count goes down", after === unseen - 2 && (await p.locator("a.ai-changes-link").textContent()) === `AI が変えた物(${after})`, `${unseen} → ${after}`);

// スマホ: 横にはみ出さない
const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await phone.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const m = await phone.newPage();
m.on("pageerror", (e) => errors.push(String(e)));
await m.goto(`${B}/ai/changes`);
await m.locator(".aic-row").first().waitFor({ timeout: 15_000 });
await m.getByRole("button", { name: "見た物も出す" }).click();
await m.locator(".aic-row.seen").first().waitFor({ timeout: 10_000 });
const crow = m.locator(".aic-row", { hasText: "AC1227 書類を出す" });
await crow.getByRole("button", { name: "AI に一言" }).click();
await m.screenshot({ path: new URL("./out/ac1227-phone.png", import.meta.url).pathname, fullPage: true });
check("phone: the list has no horizontal overflow", await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
const inside = await m.locator(".aic-row button, .aic-row textarea").evaluateAll((els) => els.every((e) => e.getBoundingClientRect().right <= window.innerWidth));
check("phone: buttons and the note box stay inside the screen", inside);
await m.goto(`${B}/ai`);
const ml = m.locator("a.ai-changes-link");
await ml.waitFor({ timeout: 15_000 });
const lb = await ml.boundingBox();
check("phone: the link on the AI screen is inside the screen", !!lb && lb.x >= 0 && lb.x + lb.width <= 390, JSON.stringify(lb));
check("phone: the AI screen does not scroll sideways", await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));

check("no page errors", errors.length === 0, errors.join(" | "));
await mcp.close();
await browser.close();
console.log(fail === 0 ? "ALL PASS" : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
