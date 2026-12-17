import { chromium } from "playwright-core";
// #1138: タスクの窓にも「あとで」を付けた(人間が「窓にも付ける」を選んだ)。
// AI の担当のタスクを窓で開き、「あとで」でしまう → 窓が閉じ、トーストで分かる(#1497) → AI の画面のあとでの数に入る
// → 窓を開き直すと「💤 〜に戻る」と「戻す」が出る → 戻す。トーストの「取り消す」でも戻せる。
// 一覧の中で開いた窓(PC)も閉じる。タスクのページ(/tasks/番号)は閉じる先が無いので、閉じずに「💤」を出す。
// 人間だけのタスクには出さない。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];
const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });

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
    const ai = async (method, path, data) =>
      (await fetch(`${B}${path}`, { method, headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "claude-code:app-dev", "content-type": "application/json" }, body: data ? JSON.stringify(data) : undefined })).json();
    const aiTitle = `AS1138 DNS を待つ ${label}`;
    const humanTitle = `AS1138 自分の用事 ${label}`;
    const aiTask = (await human("POST", "/api/tasks", { title: aiTitle, status: "todo", assigneeType: "ai", assigneeId: "claude-code:app-dev", scheduledDate: today })).task;
    const mine = (await human("POST", "/api/tasks", { title: humanTitle, status: "todo", assigneeType: "human", scheduledDate: today, steps: ["用事を済ませる"] })).task;
    check(`${label}: setup`, !!aiTask?.id && !!mine?.id);

    const p = await ctx.newPage();
    p.on("pageerror", (e) => errors.push(String(e)));
    const open = async (title) => {
      await p.goto(`${B}/`);
      await p.locator(".task-title, .row-title, button, a", { hasText: title }).first().click();
      await p.locator(".task-modal").waitFor({ timeout: 5_000 });
      await p.locator(".task-modal .title-input").waitFor({ timeout: 5_000 });
    };

    // 人間だけのタスクには出さない
    await open(humanTitle);
    await p.waitForTimeout(500);
    check(`${label}: no 「あとで」 on a human-only task`, (await p.locator(".task-modal .modal-aside").count()) === 0);
    await p.locator(".task-modal .modal-close").click();

    // AI の担当のタスク: 「あとで」でしまう
    await open(aiTitle);
    const btn = p.locator(".task-modal button.modal-aside");
    check(`${label}: the window shows 「あとで」`, await btn.waitFor({ timeout: 5_000 }).then(() => true, () => false));
    // 上の操作の並び(ピン・作業モード)に置く。題名より上で、ほかのボタンと重ならない
    const box = await btn.boundingBox();
    const titleBox = await p.locator(".task-modal .title-input").boundingBox();
    const pin = await p.locator(".task-modal .pin-toggle").boundingBox();
    const overlaps = (a, b) => !!a && !!b && a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
    check(`${label}: it sits in the top row, above the title`, !!box && !!titleBox && box.y + box.height <= titleBox.y + 1, JSON.stringify({ box, titleBox }));
    check(`${label}: it does not cover the pin button`, !overlaps(box, pin), JSON.stringify({ box, pin }));
    const hit = await p.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("button")?.textContent ?? "", { x: box.x + box.width / 2, y: box.y + 3 });
    check(`${label}: nothing covers it, even at its top edge (it can be pressed)`, hit.includes("あとで"), hit);
    const pinHit = await p.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("button")?.className ?? "", { x: pin.x + pin.width / 2, y: pin.y + 3 });
    check(`${label}: the pin button in the same row can be pressed too`, pinHit.includes("pin-toggle"), pinHit);
    await btn.click();
    const toast = p.locator(".app-toast", { hasText: "「あとで」にしまいました" });
    check(`${label}: a toast says it was set aside`, await toast.waitFor({ timeout: 5_000 }).then(() => true, () => false));
    // #1497: しまえたら窓を閉じ、元の一覧に戻る。トーストは閉じた後も見えて、画面の中に収まる
    check(`${label}: the window closes after 「あとで」`, await p.locator(".task-modal").waitFor({ state: "detached", timeout: 5_000 }).then(() => true, () => false));
    check(`${label}: the list is back (the task row is visible)`, await p.locator(".task-title, .row-title, button, a", { hasText: aiTitle }).first().isVisible());
    const tBox = await toast.boundingBox();
    const vw = p.viewportSize();
    check(`${label}: the toast stays readable after the window closes`, (await toast.isVisible()) && !!tBox && tBox.x >= 0 && tBox.x + tBox.width <= vw.width + 1 && tBox.y + tBox.height <= vw.height + 1, JSON.stringify(tBox));
    const after = await human("GET", `/api/tasks/${aiTask.id}/aside`);
    check(`${label}: the server holds it aside`, !!after.aside?.until, JSON.stringify(after));
    const feed = await human("GET", "/api/ai-feed");
    const thread = (feed.columns ?? feed).flatMap((c) => c.threads ?? []).find((t) => t.task?.id === aiTask.id);
    check(`${label}: the AI screen lists it under 「あとで」`, thread?.phase === "aside", JSON.stringify(thread?.phase));
    await p.screenshot({ path: new URL(`./out/as1138-${label}-closed.png`, import.meta.url).pathname });

    // 開き直すと、しまっている事と戻る時刻が出る
    await open(aiTitle);
    const on = p.locator(".task-modal .modal-aside.on");
    check(`${label}: the window shows when it comes back`, await on.waitFor({ timeout: 5_000 }).then(async () => ((await on.textContent()) ?? "").includes("に戻る") && !(await on.getByRole("button", { name: "戻す" }).evaluate((b) => b.getBoundingClientRect().height > 40)), () => false));
    // 戻る時刻が「…」に切れず読める
    check(`${label}: the return time is readable (not cut off)`, await on.locator(".modal-aside-note").evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await p.screenshot({ path: new URL(`./out/as1138-${label}.png`, import.meta.url).pathname });

    // 戻す(窓の中で戻すので、窓は開いたまま)
    await on.getByRole("button", { name: "戻す" }).click();
    check(`${label}: 「戻す」 brings it back`, await btn.waitFor({ timeout: 5_000 }).then(() => true, () => false));
    check(`${label}: the server no longer holds it`, (await human("GET", `/api/tasks/${aiTask.id}/aside`)).aside === null);

    // 閉じた後のトーストの「取り消す」でも戻せる
    await btn.click();
    await p.locator(".task-modal").waitFor({ state: "detached", timeout: 5_000 });
    await p.locator(".app-toast", { hasText: "「あとで」にしまいました" }).getByRole("button", { name: "取り消す" }).click();
    check(`${label}: 「取り消す」 on the toast brings it back after the window closed`, await p.locator(".app-toast", { hasText: "元に戻しました" }).waitFor({ timeout: 5_000 }).then(() => true, () => false));
    check(`${label}: the server no longer holds it (undo)`, (await human("GET", `/api/tasks/${aiTask.id}/aside`)).aside === null);

    // しまえなかった時は窓を閉じない(エラーを窓の上で読める)
    await open(aiTitle);
    await p.route(`**/api/tasks/${aiTask.id}/aside`, (r) => (r.request().method() === "POST" ? r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "しまえませんでした(テスト)" }) }) : r.continue()));
    await btn.click();
    check(`${label}: a failed put-aside shows an error`, await p.locator(".app-toast.error", { hasText: "しまえませんでした" }).waitFor({ timeout: 5_000 }).then(() => true, () => false));
    check(`${label}: a failed put-aside keeps the window open`, (await p.locator(".task-modal").count()) === 1 && (await btn.isVisible()));
    await p.unroute(`**/api/tasks/${aiTask.id}/aside`);

    // AI が書くと、窓を開き直した時に「あとで」に戻っている
    await btn.click();
    await p.locator(".task-modal").waitFor({ state: "detached", timeout: 5_000 });
    check(`${label}: held aside again`, !!(await human("GET", `/api/tasks/${aiTask.id}/aside`)).aside?.until);
    await ai("POST", `/api/tasks/${aiTask.id}/comments`, { text: "DNS が行き渡りました" });
    await open(aiTitle);
    check(`${label}: after the AI writes, it is no longer aside`, await btn.waitFor({ timeout: 5_000 }).then(() => true, () => false));
    const overflow = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(`${label}: no sideways scroll`, overflow <= 0, String(overflow));
    await p.locator(".task-modal .modal-close").click();

    // 一覧(/tasks)で開いた窓も閉じる。PC は行の下に開き、スマホは窓で開く
    await p.goto(`${B}/tasks`);
    await p.locator(".row", { hasText: aiTitle }).first().click();
    const holder = label === "pc" ? ".row-detail" : ".task-modal";
    const listBtn = p.locator(`${holder} button.modal-aside`);
    check(`${label}: the list's window shows 「あとで」`, await listBtn.waitFor({ timeout: 5_000 }).then(() => true, () => false));
    await listBtn.click();
    check(`${label}: the list's window closes after 「あとで」`, await p.locator(holder).waitFor({ state: "detached", timeout: 5_000 }).then(() => true, () => false));
    check(`${label}: the list shows a toast`, await p.locator(".app-toast", { hasText: "「あとで」にしまいました" }).waitFor({ timeout: 5_000 }).then(() => true, () => false));
    await human("DELETE", `/api/tasks/${aiTask.id}/aside`, {});

    // タスクのページは閉じる先が無いので、閉じずに「💤」を出す
    await p.goto(`${B}/tasks/${aiTask.id}`);
    const pageBtn = p.locator("button.modal-aside");
    check(`${label}: the task page shows 「あとで」`, await pageBtn.waitFor({ timeout: 5_000 }).then(() => true, () => false));
    const url = p.url();
    await pageBtn.click();
    check(`${label}: the task page stays open and shows 💤`, await p.locator(".modal-aside.on").waitFor({ timeout: 5_000 }).then(() => p.url() === url, () => false), p.url());
    await human("DELETE", `/api/tasks/${aiTask.id}/aside`, {});
    await ctx.close();
  }
  check("no page errors", errors.length === 0, errors.join(" | "));
} finally {
  await browser.close();
}
console.log(fail === 0 ? "ALL PASS" : `FAILED ${fail}`);
process.exit(fail === 0 ? 0 : 1);
