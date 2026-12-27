import { chromium } from "playwright-core";
// 36回目のレビュー: 押した所の下に別のボタンが来た時、続けて押しても、別の返事や別の画面にならない。
// 確かめる事(スマホの幅):
// - /ai の「勧めのとおり送る」を押しても、待つ間は欄の高さが変わらず、「取り消す」が見えている。続けて押しても、別の報告に返事が届かない
// - 欄の右寄りを続けて押しても、「取り消す」に当たらない
// - 番号の小さな窓の「タスクを開く」を続けて押しても、開いた窓の報告に返事が届かない。少し待てば、同じ場所も押せる
// - 窓の「完了にする」を続けて押しても、後ろの画面の別の所へ移らない
// - 番号から開いたタスクから「戻る」で帰ると、読んでいた所に戻る
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
const ME = "claude-code:app-dev";
let fail = 0;
const check = (n, ok, info = "") => {
  if (!ok) fail++;
  console.log(ok ? "PASS" : "FAIL", n, ok ? "" : info);
};
const errors = [];
const cookie = ((await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) })).headers.get("set-cookie") ?? "").split(";")[0];
const human = async (method, path, data) => (await fetch(`${B}${path}`, { method, headers: { Cookie: cookie, "content-type": "application/json" }, body: data ? JSON.stringify(data) : undefined })).json().catch(() => null);
const mcp = async (name, args) => {
  const text = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": ME, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  const res = JSON.parse(text.split("\n").find((l) => l.startsWith("data:")).slice(5)).result;
  if (res.isError) throw new Error(res.content[0].text);
  return JSON.parse(res.content[0].text);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const made = [];
const DECIDE = [
  { ask: "棚の色は、どれにするか", options: ["白", "木の色"], recommended: "白", recommended_reason: "壁に合う", background: "壁と床の色が違う", if_undecided: "注文できない" },
  { ask: "店は、どちらにするか", options: ["近い店", "安い店"], recommended: "近い店", recommended_reason: "持って帰れる", background: "2つの店にある", if_undecided: "注文できない" },
];
const report = async (title, body = "", decisions = DECIDE) => {
  const t = (await human("POST", "/api/tasks", { title, status: "todo", assigneeType: "ai", assigneeId: ME })).task;
  made.push(t.id);
  await mcp("complete_task", { id: t.id, purpose: "続けて押した時を試すため", report: `## 何の話か\n棚の件です。${body}\n\n## あなたの分\n決める事があります`, ...(decisions ? { decisions } : {}) });
  await wait(5);
  return t;
};
const task = async (id) => human("GET", `/api/tasks/${id}`);
const replies = async (id) => ((await task(id)).activity ?? []).filter((a) => a.action === "review").length;

const browser = await chromium.launch();
const open = async (path) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, timezoneId: "Asia/Tokyo" });
  const [name, value] = cookie.split("=");
  await ctx.addCookies([{ name, value, url: B }]);
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(e.message));
  await p.goto(`${B}${path}`);
  return p;
};
const center = async (loc, at = 0.5) => {
  const b = await loc.boundingBox();
  return [b.x + b.width * at, b.y + b.height / 2];
};
const seen = (loc) =>
  loc.evaluate((e) => {
    const r = e.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!top && (top === e || e.contains(top));
  });
try {
  const third = await report("TG36 椅子の高さを選ぶ");
  const second = await report("TG36 机の色を選ぶ");
  const first = await report("TG36 棚の色を選ぶ");
  const ids = [first, second, third].map((t) => t.id);

  // /ai: 欄の高さと、続けて押した時
  for (const [label, at] of [["真ん中", 0.5], ["右寄り", 0.9]]) {
    const p = await open("/ai");
    await p.getByRole("tab", { name: "開発AI" }).click();
    const card = p.locator(`#ai-thread-${first.id}`);
    const box = card.locator(".decisions");
    const send = box.locator(".decisions-send");
    await send.waitFor({ timeout: 15_000 });
    // 指の所が、画面の真ん中に来るように送る(下の報告が上がって来る余地を作る)
    await send.evaluate((e) => e.scrollIntoView({ block: "center" }));
    await wait(300);
    const before = (await box.boundingBox()).height;
    const [x, y] = await center(send, at);
    await p.touchscreen.tap(x, y);
    await card.locator(".decisions.held").waitFor({ timeout: 2_000 });
    const after = (await card.locator(".decisions.held").boundingBox()).height;
    check(`/ai ${label}: 待つ間も、欄の高さが変わらない`, Math.abs(after - before) < 2, `${before} → ${after}`);
    const cancel = card.getByRole("button", { name: "取り消す" });
    check(`/ai ${label}: 「取り消す」が見えている`, await seen(cancel));
    if (at === 0.9) await p.screenshot({ path: `${SP}/tg36-held.png` });
    await wait(1_000);
    await p.touchscreen.tap(x, y);
    await wait(200);
    check(`/ai ${label}: 続けて押しても、待っているのは1件だけ`, (await p.locator(".decisions.held").count()) === 1 && (await card.locator(".decisions.held").count()) === 1);
    await cancel.tap();
    await wait(300);
    check(`/ai ${label}: 「取り消す」を押すと、選ぶ前に戻る`, (await p.locator(".decisions.held").count()) === 0 && (await send.isVisible()));
    await p.context().close();
  }
  check("/ai: どの報告にも、返事は届いていない", (await Promise.all(ids.map(replies))).every((n) => n === 0));

  // 番号の小さな窓 → タスクを開く
  const filler = Array.from({ length: 40 }, (_, i) => `${i + 1}行目の説明です。`).join("\n\n");
  const reader = await report("TG36 部屋の配置を決める", `\n\n${filler}\n\n#${second.seq} を先に決めます。\n\n${filler}`, null);
  const p = await open("/ai");
  await p.getByRole("tab", { name: "開発AI" }).click();
  await p.locator(`#ai-thread-${reader.id}`).waitFor({ timeout: 10_000 });
  await p.evaluate((id) => window.dispatchEvent(new CustomEvent("todo:open-task", { detail: { id } })), reader.id);
  await p.locator(".task-modal").waitFor({ timeout: 10_000 });
  // 報告は、下の帯を押すとせり上がる面で読む(#1758)
  const askBar = p.locator(".ask-bar-open");
  await askBar.tap();
  const ref = p.locator(".ask-sheet.open .task-ref", { hasText: `#${second.seq}` }).first();
  await ref.waitFor({ timeout: 10_000 });
  await ref.evaluate((e) => e.scrollIntoView({ block: "center" }));
  await wait(400);
  const place = await p.evaluate(() => document.querySelector(".ask-sheet-body").scrollTop);
  await ref.tap();
  const go = p.getByRole("button", { name: "タスクを開く" });
  await go.waitFor({ timeout: 5_000 });
  await wait(300);
  const [gx, gy] = await center(go);
  await p.touchscreen.tap(gx, gy);
  const dockSend = p.locator(".ask-sheet .reply-dock .decisions-send");
  const sheetOpen = () => p.locator(".ask-sheet.open").count();
  for (const ms of [350, 350, 400]) {
    await wait(ms);
    await p.touchscreen.tap(gx, gy);
  }
  const under = await p.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest("button")?.textContent ?? "", [gx, gy]);
  check("小さな窓: 続けて押しても、開いた窓の下の帯に当たらず、返事もしない", (await sheetOpen()) === 0 && (await p.locator(".decisions.held").count()) === 0, under);
  await wait(1_600);
  const [bx, by] = await center(askBar);
  for (const ms of [0, 350, 350, 400]) {
    await wait(ms);
    await p.touchscreen.tap(bx, by);
  }
  const risen = await p.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest("button")?.textContent ?? "", [bx, by]);
  check("(前提)帯を押した場所に、送るボタンが来ている", /送る/.test(risen), risen);
  check("下の帯: 続けて押しても、開いた報告に返事をしない", (await sheetOpen()) === 1 && (await p.locator(".decisions.held").count()) === 0 && (await dockSend.count()) === 1);
  await wait(1_600);
  const [dx, dy] = await center(dockSend, 0.85);
  await p.touchscreen.tap(dx, dy);
  await p.locator(".reply-dock .decisions.held").waitFor({ timeout: 2_000 }).catch(() => {});
  check("少し待てば、同じ場所も押せる", (await p.locator(".reply-dock .decisions.held").count()) === 1);
  await wait(500);
  await p.touchscreen.tap(dx, dy);
  await wait(200);
  check("下の欄の右寄りを続けて押しても、取り消しに当たらない", (await p.locator(".reply-dock .decisions.held").count()) === 1);
  await p.locator(".reply-dock").getByRole("button", { name: "取り消す" }).tap();

  // 戻る
  await p.getByRole("button", { name: "元のタスクへ戻る" }).tap();
  await p.waitForFunction((y) => Math.abs((document.querySelector(".ask-sheet.open .ask-sheet-body")?.scrollTop ?? 0) - y) < 40, place, { timeout: 8_000 }).catch(() => {});
  const now = await p.evaluate(() => document.querySelector(".ask-sheet.open .ask-sheet-body")?.scrollTop ?? 0);
  check("「戻る」で、読んでいた所に戻る", place > 300 && Math.abs(now - place) < 40, `${place} → ${now}`);

  // 完了にする → 窓が閉じる
  const done = p.locator(".reply-dock").getByRole("button", { name: "完了にする" });
  await done.waitFor({ timeout: 5_000 });
  const url = p.url();
  const [ox, oy] = await center(done);
  await p.touchscreen.tap(ox, oy);
  await p.locator(".task-modal").waitFor({ state: "detached", timeout: 10_000 });
  const y0 = await p.evaluate(() => scrollY);
  await wait(500);
  await p.touchscreen.tap(ox, oy);
  await wait(800);
  check("「完了にする」で窓が閉じた後、続けて押しても、画面が動かない", p.url() === url && (await p.locator(".task-modal").count()) === 0 && (await p.evaluate(() => scrollY)) === y0, `${url} → ${p.url()}`);
  check("報告は完了になっている", (await task(reader.id)).task.status === "done");
  await p.context().close();
} finally {
  for (const id of made) await human("PATCH", `/api/tasks/${id}`, { status: "archived" });
  await browser.close();
}
check("画面のエラーが無い", errors.length === 0, errors.join(" / "));
console.log(fail === 0 ? "ALL PASS" : `${fail} FAIL`);
process.exit(fail === 0 ? 0 : 1);
