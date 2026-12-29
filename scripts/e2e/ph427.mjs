import { chromium } from "playwright-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
// AI画面の頼む欄・返信・続けて依頼・ほかの答えに写真か動画を添える(#427・#428・#430・#440)。scripts/e2e/run.sh から起動する
// - 頼む欄で写真を選ぶと縮めて並べ、依頼と一緒に送る。依頼に写真が付き、説明の末尾で AI に知らせる
// - 返信でも写真を添えられる。本文が空でも、写真だけで返信できる
// - 報告への「続けて依頼する」でも写真を添えられる。続けて頼む文の末尾で AI に知らせる
// - 質問の「ほかの答えを書く」でも写真を添えられる。答えの文の末尾で AI に知らせる(#440)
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
// 報告まで済んだ依頼(続けて依頼する欄を開くため)。報告は MCP の complete_task で出す
const done = (await req("POST", "/api/tasks", { title: "PH 報告の届いた依頼", status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;
const mcp = new Client({ name: "ph", version: "1" });
await mcp.connect(new StreamableHTTPClientTransport(new URL(`${B}/api/mcp`), { requestInit: { headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": AI } } }));
await mcp.callTool({ name: "claim_task", arguments: { task_id: done.id } });
await mcp.callTool({ name: "update_task", arguments: { id: done.id, status: "doing" } });
await mcp.callTool({ name: "complete_task", arguments: { purpose: "画面の流れを試すため", id: done.id, report: "何の話か: テストの報告です。直しました。あなたの分は、ありません" } });
// 質問の出た依頼(#440: ほかの答えを書く欄に写真を添えるため)。質問は MCP の ask_human で出す
const quizzed = (await req("POST", "/api/tasks", { title: "PH 質問の出た依頼", status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;
await mcp.callTool({ name: "claim_task", arguments: { task_id: quizzed.id } });
await mcp.callTool({ name: "update_task", arguments: { id: quizzed.id, status: "doing" } });
await mcp.callTool({ name: "ask_human", arguments: { purpose: "画面の流れを試すため", task_id: quizzed.id, question: "どちらの色にしますか", options: ["青", "赤"] } });
await mcp.close();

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
const compact = ask.locator(".photo-pick-btn.compact:not(.file-pick-btn)");
check("the photo button shows before typing", (await compact.count()) === 1 && (await compact.isVisible()), String(await compact.count()));
const cbox = await compact.boundingBox();
check("the collapsed photo button is big enough to tap", !!cbox && cbox.width >= 40 && cbox.height >= 40, JSON.stringify(cbox));
await ask.locator('input[type="file"][accept^="image/*"]').setInputFiles([await photo("ask")]);
await ask.locator(".capture-thumb").first().waitFor({ timeout: 10_000 }).catch(() => {});
check("picking a photo first opens the ask box", (await col.locator(".ai-ask.open").count()) === 1 && (await compact.count()) === 0);
await ask.locator("textarea").fill("PH 写真つきの依頼\nこの画面の下のずれを見て");
check("the picked photo shows as a thumbnail in the ask box", (await ask.locator(".capture-thumb").count()) === 1);
check("the ask box has a photo button", (await ask.getByRole("button", { name: /依頼に写真か動画を添える/ }).count()) === 1);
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
await reply.locator('input[type="file"][accept^="image/*"]').setInputFiles([await photo("reply")]);
await reply.locator(".capture-thumb").first().waitFor({ timeout: 10_000 }).catch(() => {});
check("a photo alone enables the reply", !(await sendBtn.isDisabled()));
// 列の一番下の返信は、右下の AI のボタンと重なることがある。答えの欄(#440)と同じく、中ほどへ送ってから押す
await reply.evaluate((el) => el.scrollIntoView({ block: "center" }));
await sendBtn.click();
const replied = p.locator(".app-toast", { hasText: "に返信しました" });
await replied.waitFor({ timeout: 15_000 }).catch(() => {});
check("the toast says the photo went with the reply", ((await replied.textContent()) ?? "").includes("写真 1枚を添えた"), await replied.textContent().catch(() => ""));
const workPhotos = (await req("GET", `/api/tasks/${work.id}/capture`)).json?.attachments ?? [];
check("the task has the reply's photo", workPhotos.length === 1 && workPhotos[0].position === 1);
const briefing = (await req("GET", `/api/tasks/${work.id}/briefing`, undefined, AI)).json;
const md = briefing?.markdown ?? JSON.stringify(briefing);
check("the AI's briefing points at the photo as material, not as an intake", md.includes("人間が頼む欄・返信・続けて依頼・質問の答えに添えた写真") && md.includes("📎 写真 1枚を添えました(get_attachments で from=1 から読む)"), md.slice(0, 300));

// 続けて依頼する(#430): 報告への続けて頼む欄にも写真のボタンが出て、文と写真を一緒に送る
const doneThread = p.locator(`#ai-thread-${done.id}`);
await doneThread.getByRole("button", { name: "続けて依頼する" }).click();
const rejectBox = doneThread.locator(".ai-reply");
await rejectBox.waitFor({ timeout: 5000 }).catch(() => {});
check("the follow-up box has a photo button", (await rejectBox.getByRole("button", { name: "続けて頼むことに写真か動画を添える" }).count()) === 1);
await rejectBox.locator('input[type="file"][accept^="image/*"]').setInputFiles([await photo("again")]);
await rejectBox.locator(".capture-thumb").first().waitFor({ timeout: 10_000 }).catch(() => {});
await rejectBox.locator("textarea").fill("まだ下がずれている");
await p.screenshot({ path: `${SP}/ph430-reject.png`, fullPage: true });
// 欄の下端は、下に浮かぶボタンに重なる。押す前に真ん中へ寄せる(人も、送る前に送るボタンが見える所まで動かす)
await rejectBox.evaluate((el) => el.scrollIntoView({ block: "center" }));
await rejectBox.locator("button.danger").click();
const again = p.locator(".app-toast", { hasText: "を続けて依頼しました" });
await again.waitFor({ timeout: 15_000 }).catch(() => {});
check("the toast says the photo went with the follow-up", ((await again.textContent({ timeout: 1000 }).catch(() => "")) ?? "").includes("写真 1枚を添えた"));
const donePhotos = (await req("GET", `/api/tasks/${done.id}/capture`)).json?.attachments ?? [];
check("the reported task has the follow-up's photo", donePhotos.length === 1 && donePhotos[0].position === 1, JSON.stringify(donePhotos.map((a) => a.position)));
const doneTask = (await req("GET", `/api/tasks/${done.id}`)).json?.task;
check("the follow-up sent the task back to the AI", doneTask?.status === "todo", doneTask?.status);
const doneMd = (await req("GET", `/api/tasks/${done.id}/briefing`, undefined, AI)).json?.markdown ?? "";
check("the AI's briefing has the follow-up text with the photo note", doneMd.includes("まだ下がずれている\n\n📎 写真 1枚を添えました(get_attachments で from=1 から読む)"), doneMd.slice(0, 400));

// ほかの答えを書く(#440): 質問の答えの欄にも写真のボタンが出て、文と写真を一緒に送る
const quizThread = p.locator(`#ai-thread-${quizzed.id}`);
await quizThread.getByRole("button", { name: "ほかの答えを書く" }).click();
const answerBox = quizThread.locator(".ai-reply");
await answerBox.waitFor({ timeout: 5000 }).catch(() => {});
check("the other-answer box has a photo button", (await answerBox.getByRole("button", { name: "答えに写真か動画を添える" }).count()) === 1);
await answerBox.locator('input[type="file"][accept^="image/*"]').setInputFiles([await photo("answer")]);
await answerBox.locator(".capture-thumb").first().waitFor({ timeout: 10_000 }).catch(() => {});
await answerBox.locator("textarea").fill("この写真の色にしたい");
await p.screenshot({ path: `${SP}/ph440-answer.png`, fullPage: true });
await answerBox.evaluate((el) => el.scrollIntoView({ block: "center" }));
await answerBox.locator("button.primary").click();
const answered = p.locator(".app-toast", { hasText: "に答えました" });
await answered.waitFor({ timeout: 15_000 }).catch(() => {});
check("the toast says the photo went with the answer", ((await answered.textContent({ timeout: 1000 }).catch(() => "")) ?? "").includes("写真 1枚を添えた"));
const quizPhotos = (await req("GET", `/api/tasks/${quizzed.id}/capture`)).json?.attachments ?? [];
check("the quizzed task has the answer's photo", quizPhotos.length === 1 && quizPhotos[0].position === 1, JSON.stringify(quizPhotos.map((a) => a.position)));
const quizMd = (await req("GET", `/api/tasks/${quizzed.id}/briefing`, undefined, AI)).json?.markdown ?? "";
check("the AI's briefing has the answer with the photo note", quizMd.includes("この写真の色にしたい\n\n📎 写真 1枚を添えました(get_attachments で from=1 から読む)"), quizMd.slice(0, 400));
// 最後に、写真を6枚選んでも、札は小さいまま並び、「頼む」が画面に残る(29回目。.capture-thumbs の 96px が打ち消し、
// 札が約140×190pxの2列になって、上に貼り付く頼む欄が「頼む」を画面の下へ押し出した)
await p.evaluate(() => window.scrollTo(0, 0));
await ask.locator('input[type="file"][accept^="image/*"]').setInputFiles(await Promise.all([1, 2, 3, 4, 5, 6].map((i) => photo(`many${i}`))));
await ask.locator(".capture-thumb").nth(5).waitFor({ timeout: 10_000 }).catch(() => {});
const tb = await ask.locator(".capture-thumb").first().boundingBox();
check("photo thumbnails in the ask box stay small", !!tb && tb.width <= 60 && tb.height <= 60, JSON.stringify(tb));
const sendBox = await ask.getByRole("button", { name: "頼む" }).boundingBox();
check("the ask button stays on screen with six photos", !!sendBox && sendBox.y >= 0 && sendBox.y + sendBox.height <= 844, JSON.stringify(sendBox));
await p.screenshot({ path: `${SP}/ph427-six.png` });
for (let i = 0; i < 6 && (await ask.locator(".capture-remove").count()); i++) await ask.locator(".capture-remove").first().click();
check("the six photos can be removed again", (await ask.locator(".capture-thumb").count()) === 0);

check("no horizontal overflow", (await p.evaluate(() => document.documentElement.scrollWidth)) <= 390);
check("no page errors", errors.length === 0, errors.join(" | "));

await browser.close();
console.log(fail ? `${fail} FAILED` : "ALL PASS");
process.exit(fail ? 1 : 0);
