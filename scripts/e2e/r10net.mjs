import { chromium } from "playwright-core";
// 10回目: 打ち切り・再送・取り消しの順序。scripts/e2e/run.sh から起動する。
// 接続先は環境変数で渡す: E2E_BASE / E2E_PASSWORD / E2E_TOKEN
const __E2E = {
  base: process.env.E2E_BASE ?? "http://127.0.0.1:4024",
  password: process.env.E2E_PASSWORD ?? "testpass",
  token: process.env.E2E_TOKEN ?? "testtoken",
  chromium: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium",
};

const B = __E2E.base;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const api = async (path) => (await fetch(B + path, { headers: { Authorization: `Bearer ${__E2E.token}` } })).json();
const statusOf = async (id) => (await api(`/api/tasks/${id}`)).task.status;
const browser = await chromium.launch({ executablePath: __E2E.chromium });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await ctx.request.post(`${B}/api/login`, { data: { password: __E2E.password } });
const m = await ctx.newPage();
await m.goto(`${B}/todo`);
await m.waitForTimeout(1200);
const seqOf = async (i) => Number((await m.locator(".row .task-id").nth(i).textContent()).slice(1));
const taskBySeq = async (seq) => (await api("/api/tasks?view=all")).tasks.find((t) => t.seq === seq);

// --- 打ち切りの後の取り消し: 台帳に届いていた完了も戻す(以前は送信待ちから外すだけで、完了のまま残った)
const seq = await seqOf(0);
const t = await taskBySeq(seq);
await m.route(`**/api/tasks/${t.id}`, async (route) => {
  if (route.request().method() !== "PATCH") return route.continue();
  const res = await route.fetch(); // 台帳には届く
  await new Promise((r) => setTimeout(r, 10_000)); // 応答だけ返らない
  await route.fulfill({ response: res }).catch(() => {});
});
await m.locator(".row .status-btn").first().tap();
await m.waitForTimeout(8800);
check("timeout: 台帳には完了が届いている", (await statusOf(t.id)) === "done");
const toastText = (await m.locator(".app-toast").first().textContent()) ?? "";
check("timeout: 送信待ちの取り消し付きトースト", toastText.includes("送信待ち"), toastText);
await m.unroute(`**/api/tasks/${t.id}`);
await m.locator(".app-toast .ghost-btn").first().tap();
await m.waitForTimeout(2500);
check("timeout: 取り消すと台帳でも完了が戻る", (await statusOf(t.id)) !== "done", await statusOf(t.id));
check("timeout: 送信待ちは空になる", (await m.evaluate(() => localStorage.getItem("todo:queue"))) === null);

// --- 落ちる前の「送信中」が残っていても、積んだ順に送る(後回しにすると古い更新が新しい更新を上書きした)
const u = (await api("/api/tasks?view=all")).tasks.find((x) => x.status === "todo" && x.id !== t.id);
await m.evaluate((id) => {
  const at = new Date().toISOString();
  localStorage.setItem(
    "todo:queue",
    JSON.stringify([
      { qid: "qa", id, patch: { status: "doing" }, at, sending: true },
      { qid: "qb", id, patch: { status: "done" }, at },
    ])
  );
}, u.id);
await m.reload();
await m.waitForTimeout(800);
await m.evaluate(() => window.dispatchEvent(new Event("online")));
await m.waitForTimeout(2500);
check("order: 送信中の名残りがあっても最後の更新が勝つ", (await statusOf(u.id)) === "done", await statusOf(u.id));

// --- 再送中に移動を取り消すと、元の置き場へ戻す(以前は revert が 400 で捨てられ、移した先に残った)
const v = (await api("/api/tasks?view=all")).tasks.find((x) => x.status === "todo" && ![t.id, u.id].includes(x.id));
await m.route(`**/api/tasks/${v.id}`, async (route) => {
  if (route.request().method() === "PATCH") await new Promise((r) => setTimeout(r, 1500));
  await route.continue();
});
await m.evaluate((id) => {
  localStorage.setItem(
    "todo:queue",
    JSON.stringify([{ qid: "qm", id, patch: { status: "doing" }, at: new Date().toISOString(), undoPatch: { status: "todo" }, label: "移動" }])
  );
  window.dispatchEvent(new Event("online"));
}, v.id);
await m.waitForTimeout(500);
// 送信中に取り消しの印を付ける(画面の「取り消す」と同じ)
await m.evaluate(() => {
  const q = JSON.parse(localStorage.getItem("todo:queue") ?? "[]");
  q[0].undo = true;
  localStorage.setItem("todo:queue", JSON.stringify(q));
});
await m.waitForTimeout(4000);
check("undo while sending: 移動を取り消すと元の置き場へ戻る", (await statusOf(v.id)) === "todo", await statusOf(v.id));
await m.unroute(`**/api/tasks/${v.id}`);

// --- 同じタスクの送信待ちが残っている時の操作は、列の後ろに積む(直接送ると、後の再送が古い値で上書きした)
await m.goto(`${B}/todo`);
await m.waitForTimeout(1200);
const wSeq = await seqOf(0);
const w = await taskBySeq(wSeq);
await m.evaluate((id) => {
  // 届かなかった「Todo へ」の送信待ち(行は Todo のまま見える)。直接完了を送ると、後の再送が Todo へ戻していた
  localStorage.setItem("todo:queue", JSON.stringify([{ qid: "qw", id, patch: { status: "todo" }, at: new Date().toISOString() }]));
}, w.id);
await m.reload();
await m.waitForTimeout(1200);
// その行を完了にする
await m.locator(".row", { hasText: `#${wSeq}` }).locator(".status-btn").first().tap();
await m.waitForTimeout(3500);
check("queued then complete: 最後の操作(完了)が残る", (await statusOf(w.id)) === "done", await statusOf(w.id));

// --- 12回目: 送信中の移動を取り消すと、逆の更新はその位置で送る(後ろに積んだ完了を打ち消さない)
const y = (await api("/api/tasks?view=all")).tasks.find((z) => z.status === "todo" && ![t.id, u.id, v.id, w.id].includes(z.id));
await m.route(`**/api/tasks/${y.id}`, async (route) => {
  if (route.request().method() === "PATCH") await new Promise((r) => setTimeout(r, 1500));
  await route.continue();
});
await m.evaluate((id) => {
  const at = new Date().toISOString();
  localStorage.setItem(
    "todo:queue",
    JSON.stringify([
      { qid: "ya", id, patch: { status: "doing" }, at, undoPatch: { status: "todo" }, label: "移動" },
      { qid: "yb", id, patch: { status: "done" }, at, undoPatch: { revert: true, from: "done" }, label: "完了" },
    ])
  );
  window.dispatchEvent(new Event("online"));
}, y.id);
await m.waitForTimeout(500);
await m.evaluate(() => {
  const q = JSON.parse(localStorage.getItem("todo:queue") ?? "[]");
  if (q[0]) q[0].undo = true;
  localStorage.setItem("todo:queue", JSON.stringify(q));
});
await m.waitForTimeout(6000);
check("undo in place: 移動の取り消しの後も、後に積んだ完了が残る", (await statusOf(y.id)) === "done", await statusOf(y.id));
await m.unroute(`**/api/tasks/${y.id}`);

// --- 記法だけの追加は、圏外でもその場でタイトルが空だと知らせる(以前は送信待ちに積まれ、つながった後に捨てられた)
await m.goto(`${B}/`);
await m.waitForTimeout(1000);
await m.locator(".add-fab").tap();
await m.waitForSelector(".mqa-modal");
await ctx.setOffline(true);
await m.locator(".mqa-input").fill("@ai p1 due:tomorrow");
await m.locator(".mqa-modal button[type=submit]").click();
await m.waitForTimeout(500);
const err = (await m.locator(".mqa-error, .app-toast").first().textContent().catch(() => "")) ?? "";
check("empty title offline: その場で知らせる", err.includes("タイトルが空"), err);
check("empty title offline: 送信待ちに積まない", (await m.evaluate(() => localStorage.getItem("todo:queue"))) === null);
await ctx.setOffline(false);

await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
