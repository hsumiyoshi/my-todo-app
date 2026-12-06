import { chromium } from "playwright-core";
// #1122 の B: タスクのしおり。作業中のタスクを20秒以上開いて閉じる時に、「次にやる事」を1行だけ聞く(飛ばせる)。
// 残したしおりは、次に開くと窓の題名のすぐ下に出る。飛ばすと、今日はそのタスクで聞かない。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];
const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
const NOTE = "見積りは2社まで。次は3社目に電話する";

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  for (const [label, options] of [
    ["pc", { viewport: { width: 1280, height: 900 } }],
    ["phone", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 }],
  ]) {
    const ctx = await browser.newContext({ timezoneId: "Asia/Tokyo", ...options });
    await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
    const cookie = (await ctx.cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
    const human = async (method, path, data) =>
      (await fetch(`${B}${path}`, { method, headers: { Cookie: cookie, "content-type": "application/json" }, body: data ? JSON.stringify(data) : undefined })).json();
    const title = `RS1122 見積りを集める ${label}`;
    const task = (await human("POST", "/api/tasks", { title, status: "doing", assigneeType: "human", scheduledDate: today })).task;
    check(`${label}: setup: a task in progress`, task?.status === "doing", JSON.stringify(task?.status));

    const p = await ctx.newPage();
    await p.clock.install();
    p.on("pageerror", (e) => errors.push(String(e)));
    await p.goto(`${B}/`);
    const open = async () => {
      await p.locator(".task-title, .row-title, button, a", { hasText: title }).first().click();
      await p.locator(".task-modal").waitFor({ timeout: 5_000 });
    };
    const modalGone = () => p.locator(".task-modal").waitFor({ state: "detached", timeout: 5_000 }).then(() => true, () => false);
    await p.locator(".view-title").waitFor({ timeout: 10_000 });
    await open();
    check(`${label}: a task without a note offers to write one`, (await p.locator(".task-modal .resume-note-add").count()) === 1);

    // 1. 20秒以上開いて閉じると、聞く。残すと閉じ、しおりが残る
    await p.clock.fastForward(21_000);
    await p.locator(".task-modal .modal-close").click();
    const prompt = p.locator(".note-prompt");
    check(`${label}: closing after 20s asks for the next step`, await prompt.waitFor({ timeout: 3_000 }).then(() => true, () => false));
    check(`${label}: the window stays open while asking`, (await p.locator(".task-modal").count()) === 1);
    if (label === "phone") {
      const box = await prompt.boundingBox();
      check("phone: the question is on screen", !!box && box.y >= 0 && box.y + box.height <= 844 + 1, JSON.stringify(box));
    }
    await prompt.locator("input").fill(NOTE);
    await p.screenshot({ path: `${SP}/rs1122-${label}-prompt.png` });
    await prompt.getByRole("button", { name: "残して閉じる" }).click();
    check(`${label}: 残して閉じる closes the window`, await modalGone());
    const saved = (await human("GET", `/api/tasks/${task.id}`)).task;
    check(`${label}: the note is saved as yours`, saved?.resumeNote === NOTE && saved?.resumeNoteBy === "human", JSON.stringify([saved?.resumeNote, saved?.resumeNoteBy]));

    // 2. 次に開くと、題名のすぐ下に出る
    await open();
    const shown = p.locator(".task-modal .resume-note");
    check(`${label}: the note shows at the top`, ((await shown.locator(".resume-note-text").textContent()) ?? "") === NOTE);
    check(`${label}: it says who wrote it`, ((await shown.locator(".resume-note-meta").textContent()) ?? "").includes("あなた"));
    await p.screenshot({ path: `${SP}/rs1122-${label}-note.png` });

    // 3. すぐ閉じた時は聞かない
    await p.locator(".task-modal .modal-close").click();
    check(`${label}: closing right away does not ask`, await modalGone());

    // 4. 飛ばすと閉じ、今日はこのタスクで聞かない
    await open();
    await p.clock.fastForward(21_000);
    await p.keyboard.press("Escape");
    check(`${label}: Escape also asks`, await prompt.waitFor({ timeout: 3_000 }).then(() => true, () => false));
    await prompt.getByRole("button", { name: "飛ばす" }).click();
    check(`${label}: 飛ばす closes the window`, await modalGone());
    await open();
    await p.clock.fastForward(21_000);
    await p.locator(".task-modal .modal-close").click();
    check(`${label}: after skipping, it does not ask again today`, await modalGone());
    check(`${label}: skipping keeps the note`, (await human("GET", `/api/tasks/${task.id}`)).task?.resumeNote === NOTE);

    // 4. AI が書いたしおりは、人間が窓からコメントで先へ進めると消える(33回目。済んだ一手を「次は」と出し続けた)
    const aiTitle = `RS1122 AI のしおり ${label}`;
    const aiTask = (await human("POST", "/api/tasks", { title: aiTitle, status: "todo", assigneeType: "human", scheduledDate: today })).task;
    const mcpText = await fetch(`${B}/api/mcp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "claude-code:rs1122", "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "set_resume_note", arguments: { task_id: aiTask.id, text: "次は2社目に電話する" } } }),
    }).then((r) => r.text());
    check(`${label}: setup: the AI wrote a note`, mcpText.includes("次は2社目に電話する"), mcpText.slice(0, 120));
    await p.reload();
    await p.locator(".view-title").waitFor({ timeout: 10_000 });
    await p.locator(".task-title, .row-title, button, a", { hasText: aiTitle }).first().click();
    await p.locator(".task-modal").waitFor({ timeout: 5_000 });
    const aiNote = p.locator(".task-modal .resume-note-text");
    check(`${label}: the AI note shows at the top`, ((await aiNote.textContent().catch(() => "")) ?? "") === "次は2社目に電話する");
    await p.locator(".task-modal .comment-box textarea").fill("2社目にも電話した。次は見積りが来たら比べる");
    await p.locator(".task-modal .comment-actions").getByRole("button", { name: "コメント", exact: true }).click();
    check(`${label}: after your comment, the old AI note is gone`, await aiNote.waitFor({ state: "detached", timeout: 5_000 }).then(() => true, () => false));
    check(`${label}: it is gone from the task too`, (await human("GET", `/api/tasks/${aiTask.id}`)).task?.resumeNote === null);
    await ctx.close();
  }
} finally {
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | ").slice(0, 200));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
