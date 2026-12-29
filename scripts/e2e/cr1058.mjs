import { chromium } from "playwright-core";
// #1058: タスクの詳細で、報告待ちのタスクにコメントを打つと「続けて依頼する」と同じ動きにする。scripts/e2e/run.sh から起動する
// - 送る前に、報告への返事になると、下の1行で知らせる(#1792)
// - 送ると Todo に戻り、AI に差し戻しとして届く(報告の「続けて依頼する」と同じ記録)
// - 報告待ちでないタスクには、知らせを出さず、ふつうのコメントのまま
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const H = (ai) => (ai ? { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": ai } : { Cookie: COOKIE, "content-type": "application/json", origin: B });
const req = async (m, p, b, ai) => { const r = await fetch(B + p, { method: m, headers: H(ai), body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };
const AI = "claude-code:haruki";
const reported = async (title) => {
  const t = (await req("POST", "/api/tasks", { title, status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;
  await req("PATCH", `/api/tasks/${t.id}`, { status: "doing" }, AI);
  await req("PATCH", `/api/tasks/${t.id}`, { status: "done", report: "何の話か: 見積もりを作りました。\n\nあなたの分は、ありません" }, AI);
  return t;
};
const rep = await reported("CR1058 見積もりを作る");
const plain = (await req("POST", "/api/tasks", { title: "CR1058 まだ報告の無い依頼", status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  for (const [name, viewport] of [["pc", { width: 1280, height: 900 }], ["phone", { width: 390, height: 844 }]]) {
    const ctx = await browser.newContext({ viewport, timezoneId: "Asia/Tokyo", ...(name === "phone" ? { isMobile: true, hasTouch: true } : {}) });
    await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
    const p = await ctx.newPage();
    p.on("pageerror", (e) => errors.push(String(e)));
    await p.goto(B + "/todo");
    await p.waitForTimeout(800);
    const open = async (id) => {
      await p.evaluate((tid) => window.dispatchEvent(new CustomEvent("todo:open-task", { detail: { id: tid } })), id);
      await p.locator(".task-modal .modal-head").waitFor({ timeout: 10_000 });
      await p.waitForTimeout(700);
    };
    const close = async () => {
      await p.keyboard.press("Escape");
      await p.waitForTimeout(500);
    };
    const note = () => p.locator(".task-modal .send-note");
    const box = () => p.locator(".task-modal .comment-box textarea");
    const sendBtn = () => p.locator(".task-modal .comment-actions").getByRole("button", { name: "送る", exact: true });

    // 1. 報告の無い依頼: 知らせを出さず、ふつうのコメントのまま
    await open(plain.id);
    check(`${name} 1 報告の無い依頼には、続けての依頼の知らせを出さない`, !((await note().textContent()) ?? "").includes("続けて依頼する"));
    await box().fill(`CR1058 ${name} 急ぎでお願い`);
    await sendBtn().click();
    await p.waitForTimeout(1200);
    const s1 = (await req("GET", `/api/tasks/${plain.id}`)).json;
    check(`${name} 1 ふつうのコメントとして残り、Todo のまま`, s1.task.status === "todo" && s1.activity.some((a) => a.action === "comment" && (a.detail ?? "").includes(`CR1058 ${name} 急ぎでお願い`)) && !s1.activity.some((a) => a.action === "review"));
    await close();

    // 2. 報告待ち: 送る前に知らせる
    const t = name === "pc" ? rep : await reported("CR1058 スマホから続けて頼む");
    await open(t.id);
    check(`${name} 2 報告待ちには、続けての依頼になると知らせる`, ((await note().textContent()) ?? "").includes("「続けて依頼する」と同じ"), (await note().textContent().catch(() => "")) ?? "");
    if (name === "phone") await p.screenshot({ path: `${SP}/cr1058-phone.png` });

    // 3. 送ると、続けての依頼になる
    const text = `CR1058 ${name} 単価を税込みで出し直して`;
    await box().fill(text);
    await sendBtn().click();
    const toast = p.locator(".app-toast", { hasText: "を続けて依頼しました" });
    await toast.first().waitFor({ timeout: 5000 }).catch(() => {});
    check(`${name} 3 「続けて依頼しました」と知らせる`, (await toast.count()) >= 1);
    await p.waitForTimeout(1200);
    const s3 = (await req("GET", `/api/tasks/${t.id}`)).json;
    const rv = s3.activity.filter((a) => a.action === "review").map((a) => JSON.parse(a.detail ?? "{}"));
    check(`${name} 3 Todo に戻り、AI の担当のまま`, s3.task.status === "todo" && s3.task.assigneeId === AI && !s3.task.reportedAt, JSON.stringify([s3.task.status, s3.task.assigneeId, s3.task.reportedAt]));
    check(`${name} 3 報告の「続けて依頼する」と同じ記録(理由が書いた文)`, rv.length === 1 && rv[0].result === "reject" && rv[0].reason === text, JSON.stringify(rv));
    check(`${name} 3 書く欄は空になり、知らせは消える`, (await box().inputValue()) === "" && !((await note().textContent()) ?? "").includes("続けて依頼する"));
    const cards = (await p.locator(".task-modal .comments").textContent()) ?? "";
    check(`${name} 3 コメント欄に「差し戻し」として出る`, cards.includes(`🔙 差し戻し: ${text}`) || cards.includes(text), cards.slice(0, 120));
    if (name === "pc") await p.screenshot({ path: `${SP}/cr1058-pc.png` });
    await close();

    // 3b. 写真を添えても、続けての依頼になる(写真の知らせが依頼の文に付く)
    if (name === "pc") {
      const tp = await reported("CR1058 写真を添えて続けて頼む");
      await open(tp.id);
      const dataUrl = await p.evaluate(() => {
        const c = document.createElement("canvas");
        c.width = 320;
        c.height = 240;
        const g = c.getContext("2d");
        g.fillStyle = "#4a6cf7";
        g.fillRect(0, 0, 320, 240);
        g.fillStyle = "#000";
        g.font = "28px sans-serif";
        g.fillText("CR1058", 20, 120);
        return c.toDataURL("image/png");
      });
      const png = Buffer.from(dataUrl.split(",")[1], "base64");
      await p.locator('.task-modal .comment-box input[type="file"][accept^="image/*"]').setInputFiles([{ name: "shot.png", mimeType: "image/png", buffer: png }]);
      await p.locator(".task-modal .comment-box .capture-thumb").first().waitFor({ timeout: 10_000 }).catch(() => {});
      check("pc 3b 写真の札が出る", (await p.locator(".task-modal .comment-box .capture-thumb").count()) === 1);
      await box().fill("CR1058 この写真の所を直して");
      await sendBtn().click();
      await p.locator(".app-toast", { hasText: "写真 1枚を添えて送りました" }).first().waitFor({ timeout: 15_000 }).catch(() => {});
      await p.waitForTimeout(800);
      const sp = (await req("GET", `/api/tasks/${tp.id}`)).json;
      const rp = sp.activity.filter((a) => a.action === "review").map((a) => JSON.parse(a.detail ?? "{}"));
      check("pc 3b 写真を添えても、続けての依頼になる", sp.task.status === "todo" && rp.length === 1 && rp[0].result === "reject" && String(rp[0].reason).startsWith("CR1058 この写真の所を直して") && String(rp[0].reason).includes("写真 1枚"), JSON.stringify(rp));
      await close();
    }

    // 4. AI には、差し戻しとして届く
    const start = await fetch(`${B}/api/mcp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": AI, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "start_session", arguments: { peek: true } } }),
    }).then((r) => r.text());
    const line = start.split("\n").find((l) => l.startsWith("data:"));
    const ss = JSON.parse(JSON.parse(line.slice(5)).result.content[0].text);
    const rj = (ss.rejected ?? []).find((r) => r.task.id === t.id);
    check(`${name} 4 AI の start_session に差し戻しとして届く`, !!rj && rj.reason === text, JSON.stringify(rj ?? null).slice(0, 160));
    await ctx.close();
  }
} finally {
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" / "));
console.log(fail === 0 ? "ALL PASS" : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
