import { chromium } from "playwright-core";
// 18回目: Inbox整理で送った題名を古いカードが上書きしない・打ち切りの後の別のコメントを送る。scripts/e2e/run.sh から起動する
const __E2E = {
  base: process.env.E2E_BASE ?? "http://127.0.0.1:4024",
  password: process.env.E2E_PASSWORD ?? "testpass",
  token: process.env.E2E_TOKEN ?? "testtoken",
  chromium: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium",
};

const B = __E2E.base;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const H = { Authorization: `Bearer ${__E2E.token}`, "content-type": "application/json" };
const api = async (path) => (await fetch(B + path, { headers: H })).json();
const create = async (title, status) =>
  (await (await fetch(B + "/api/tasks", { method: "POST", headers: { ...H, "X-Actor-Id": "claude-code:r18net" }, body: JSON.stringify({ title, status }) })).json()).task;

const browser = await chromium.launch({ executablePath: __E2E.chromium });
const ctx = await browser.newContext({ viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true });
await ctx.request.post(`${B}/api/login`, { data: { password: __E2E.password } });

// --- Inbox整理: 送信待ちの題名を「今すぐ送る」で送った後に振り分けても、古い題名に戻さない
{
  const m = await ctx.newPage();
  const t = await create("R18net 古い題名", "inbox");
  await m.goto(`${B}/login`);
  await m.evaluate((id) => {
    localStorage.setItem(
      "todo:queue",
      JSON.stringify([{ qid: "qr18a", id, patch: { title: "R18net 新しい題名" }, at: new Date().toISOString(), label: "の編集", stalled: true }])
    );
  }, t.id);
  // 最初は送れない(圏外と同じ)
  await m.route(`**/api/tasks/${t.id}`, (route) => (route.request().method() === "PATCH" ? route.abort() : route.continue()));
  await m.goto(`${B}/process`);
  await m.waitForTimeout(1500);
  // 対象のカードまで「後で」で進める
  for (let i = 0; i < 30; i++) {
    const title = await m.locator(".process-card input, .process-card textarea").first().inputValue().catch(() => "");
    if (title.includes("R18net")) break;
    await m.getByRole("button", { name: /後で/ }).click();
    await m.waitForTimeout(200);
  }
  await m.unroute(`**/api/tasks/${t.id}`);
  await m.getByRole("button", { name: "今すぐ送る" }).last().click();
  await m.waitForTimeout(1500);
  await m.getByRole("button", { name: /今日やる/ }).click();
  await m.waitForTimeout(1500);
  const after = (await api(`/api/tasks/${t.id}`)).task;
  check("inbox: 送った題名を古い題名に戻さない", after.title === "R18net 新しい題名", after.title);
  check("inbox: 振り分けは通る", after.status === "todo", after.status);
  await m.close();
}

// --- 打ち切りの後に別の文を書いたら、その文を送る(前の文が届いていた知らせで消していた)
{
  const m = await ctx.newPage();
  const t = await create("R18net コメント", "todo");
  let posts = 0;
  await m.route(`**/api/tasks/${t.id}/comments`, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    posts++;
    const res = await route.fetch();
    if (posts === 1) await new Promise((r) => setTimeout(r, 10_000));
    await route.fulfill({ response: res }).catch(() => {});
  });
  await m.goto(`${B}/tasks/${t.id}`);
  await m.waitForTimeout(1500);
  const box = m.locator(".activity textarea").first();
  await box.fill("最初のコメント");
  await m.getByRole("button", { name: "コメント", exact: true }).click();
  await m.waitForTimeout(9500);
  await box.fill("まったく別の話を書きます");
  await m.getByRole("button", { name: "コメント", exact: true }).click();
  await m.waitForTimeout(2500);
  const texts = (await api(`/api/tasks/${t.id}`)).activity
    .filter((a) => a.action === "comment" && a.actor === "human")
    .map((a) => JSON.parse(a.detail).text);
  check("comment: 前の文は1件だけ", texts.filter((x) => x === "最初のコメント").length === 1, JSON.stringify(texts));
  check("comment: 別の文も送る", texts.includes("まったく別の話を書きます"), JSON.stringify(texts));
  await m.close();
}

await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
