import { chromium } from "playwright-core";
// AI画面の頼む欄・返信に写真を添える(#427・#428)。scripts/e2e/run.sh から起動する
// - 頼む欄で写真を選ぶと縮めて並べ、依頼と一緒に送る。依頼に写真が付き、説明の末尾で AI に知らせる
// - 返信でも写真を添えられる。本文が空でも、写真だけで返信できる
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
const work = (await req("POST", "/api/tasks", { title: "PH 作業中の依頼", status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));
await p.goto(`${B}/ai`);
await p.waitForTimeout(1500);
const tab = p.locator('[role="tab"]', { hasText: "開発AI" });
if (await tab.count()) await tab.first().click();
await p.waitForTimeout(500);

// 1色だけの画像は真っ白として断るので(#348)、色の付いた絵を描いて写真にする
const photo = async (label) => {
  const dataUrl = await p.evaluate((text) => {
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
  return { name: `${label}.png`, mimeType: "image/png", buffer: Buffer.from(dataUrl.split(",")[1], "base64") };
};

const col = p.locator(`section.ai-col:has(#ai-thread-${work.id})`);
await col.waitFor({ timeout: 10_000 }).catch(() => {});
await p.screenshot({ path: `${SP}/ph427-start.png`, fullPage: true });
check("the column is shown", (await col.count()) === 1);

// 頼む欄: 書く前から、たたんだ欄の横に写真のボタンが出る(#428)。写真から始めると欄が開く
const ask = col.locator(".ai-ask").first();
const compact = ask.locator(".photo-pick-btn.compact");
check("the photo button shows before typing", (await compact.count()) === 1 && (await compact.isVisible()), String(await compact.count()));
const cbox = await compact.boundingBox();
check("the collapsed photo button is big enough to tap", !!cbox && cbox.width >= 40 && cbox.height >= 40, JSON.stringify(cbox));
await ask.locator('input[type="file"]').setInputFiles([await photo("ask")]);
await ask.locator(".capture-thumb").first().waitFor({ timeout: 10_000 }).catch(() => {});
check("picking a photo first opens the ask box", (await col.locator(".ai-ask.open").count()) === 1 && (await compact.count()) === 0);
await ask.locator("textarea").fill("PH 写真つきの依頼\nこの画面の下のずれを見て");
check("the picked photo shows as a thumbnail in the ask box", (await ask.locator(".capture-thumb").count()) === 1);
check("the ask box has a photo button", (await ask.getByRole("button", { name: /依頼に写真を添える/ }).count()) === 1);
await p.screenshot({ path: `${SP}/ph427-ask.png`, fullPage: true });
await ask.getByRole("button", { name: "頼む" }).click();
const toast = p.locator(".app-toast", { hasText: "に頼みました" });
await toast.waitFor({ timeout: 15_000 }).catch(() => {});
check("the toast says the photo went with the request", ((await toast.textContent()) ?? "").includes("写真 1枚を添えた"), await toast.textContent().catch(() => ""));
const asked = ((await req("GET", "/api/tasks?q=" + encodeURIComponent("PH 写真つきの依頼"))).json?.tasks ?? []).find((t) => t.title === "PH 写真つきの依頼");
check("the request was made for the AI", !!asked && asked.assigneeId === AI, JSON.stringify(asked?.assigneeId));
const askedPhotos = asked ? (await req("GET", `/api/tasks/${asked.id}/capture`)).json?.attachments ?? [] : [];
check("the request has the photo", askedPhotos.length === 1 && askedPhotos[0].mime === "image/jpeg", JSON.stringify(askedPhotos.map((a) => a.mime)));
check("the description tells the AI where the photo is", (asked?.description ?? "").endsWith("📎 写真 1枚を添えました(get_attachments で from=1 から読む)"), asked?.description);
check("the ask box is cleared", (await ask.locator(".capture-thumb").count()) === 0 && (await ask.locator("textarea").inputValue()) === "");

// 返信: 写真だけでも返信できる
const thread = p.locator(`#ai-thread-${work.id}`);
await thread.getByRole("button", { name: "返信" }).click();
const reply = thread.locator(".ai-reply");
await reply.waitFor({ timeout: 5000 }).catch(() => {});
const sendBtn = reply.locator("button.primary");
check("reply cannot be sent empty", await sendBtn.isDisabled());
await reply.locator('input[type="file"]').setInputFiles([await photo("reply")]);
await reply.locator(".capture-thumb").first().waitFor({ timeout: 10_000 }).catch(() => {});
check("a photo alone enables the reply", !(await sendBtn.isDisabled()));
await sendBtn.click();
const replied = p.locator(".app-toast", { hasText: "に返信しました" });
await replied.waitFor({ timeout: 15_000 }).catch(() => {});
check("the toast says the photo went with the reply", ((await replied.textContent()) ?? "").includes("写真 1枚を添えた"), await replied.textContent().catch(() => ""));
const workPhotos = (await req("GET", `/api/tasks/${work.id}/capture`)).json?.attachments ?? [];
check("the task has the reply's photo", workPhotos.length === 1 && workPhotos[0].position === 1);
const briefing = (await req("GET", `/api/tasks/${work.id}/briefing`, undefined, AI)).json;
const md = briefing?.markdown ?? JSON.stringify(briefing);
check("the AI's briefing points at the photo as material, not as an intake", md.includes("人間が頼む欄・返信に添えた写真") && md.includes("📎 写真 1枚を添えました(get_attachments で from=1 から読む)"), md.slice(0, 300));
check("no horizontal overflow", (await p.evaluate(() => document.documentElement.scrollWidth)) <= 390);
check("no page errors", errors.length === 0, errors.join(" | "));

await browser.close();
console.log(fail ? `${fail} FAILED` : "ALL PASS");
process.exit(fail ? 1 : 0);
