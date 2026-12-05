import { chromium } from "playwright-core";
// #1138: タスクの窓にも「あとで」を付けた(人間が「窓にも付ける」を選んだ)。
// AI の担当のタスクを窓で開き、「あとで」でしまう → 窓に「💤 〜に戻る」と「戻す」が出る → AI の画面のあとでの数に入る → 戻す。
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
    const on = p.locator(".task-modal .modal-aside.on");
    check(`${label}: the window shows when it comes back`, await on.waitFor({ timeout: 5_000 }).then(async () => ((await on.textContent()) ?? "").includes("に戻る") && !(await on.getByRole("button", { name: "戻す" }).evaluate((b) => b.getBoundingClientRect().height > 40)), () => false));
    // 戻る時刻が「…」に切れず読める
    check(`${label}: the return time is readable (not cut off)`, await on.locator(".modal-aside-note").evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    const after = await human("GET", `/api/tasks/${aiTask.id}/aside`);
    check(`${label}: the server holds it aside`, !!after.aside?.until, JSON.stringify(after));
    const feed = await human("GET", "/api/ai-feed");
    const thread = (feed.columns ?? feed).flatMap((c) => c.threads ?? []).find((t) => t.task?.id === aiTask.id);
    check(`${label}: the AI screen lists it under 「あとで」`, thread?.phase === "aside", JSON.stringify(thread?.phase));
    await p.screenshot({ path: new URL(`./out/as1138-${label}.png`, import.meta.url).pathname });

    // 戻す
    await on.getByRole("button", { name: "戻す" }).click();
    check(`${label}: 「戻す」 brings it back`, await btn.waitFor({ timeout: 5_000 }).then(() => true, () => false));
    check(`${label}: the server no longer holds it`, (await human("GET", `/api/tasks/${aiTask.id}/aside`)).aside === null);

    // AI が書くと、窓を開き直した時に「あとで」に戻っている
    await btn.click();
    await on.waitFor({ timeout: 5_000 });
    await ai("POST", `/api/tasks/${aiTask.id}/comments`, { text: "DNS が行き渡りました" });
    await p.locator(".task-modal .modal-close").click();
    await open(aiTitle);
    check(`${label}: after the AI writes, it is no longer aside`, await btn.waitFor({ timeout: 5_000 }).then(() => true, () => false));
    const overflow = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(`${label}: no sideways scroll`, overflow <= 0, String(overflow));
    await ctx.close();
  }
  check("no page errors", errors.length === 0, errors.join(" | "));
} finally {
  await browser.close();
}
console.log(fail === 0 ? "ALL PASS" : `FAILED ${fail}`);
process.exit(fail === 0 ? 0 : 1);
