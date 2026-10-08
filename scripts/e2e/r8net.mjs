import { chromium } from "playwright-core";
// 8回目: 電波が弱い・途切れる場面。scripts/e2e/run.sh から起動する。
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

// --- 応答が遅くても、押した行はすぐ消え、トーストが出る(二度押しを防ぐ)
const slowSeq = await seqOf(0);
const slow = await taskBySeq(slowSeq);
await m.route(`**/api/tasks/${slow.id}`, async (route) => {
  if (route.request().method() === "PATCH") await new Promise((r) => setTimeout(r, 3000));
  await route.continue();
});
await m.locator(".row .status-btn").first().tap();
await m.waitForTimeout(400);
const stillThere = await m.locator(".row .task-id", { hasText: `#${slowSeq}` }).count();
check("slow: 押した行は応答を待たずに消える", stillThere === 0);
check("slow: 完了のトーストも応答を待たずに出る", (await m.locator(".app-toast").count()) > 0);
await m.waitForTimeout(3500);
check("slow: 応答の後は完了になっている", (await statusOf(slow.id)) === "done");
await m.unroute(`**/api/tasks/${slow.id}`);

// --- 送信待ちの再送中に積まれた操作を消さない(以前は再送の開始時の写しで上書きしていた)
const aSeq = await seqOf(0);
const bSeq = await seqOf(1);
const a = await taskBySeq(aSeq);
const b = await taskBySeq(bSeq);
await m.route(`**/api/tasks/${a.id}`, async (route) => {
  if (route.request().method() === "PATCH") await new Promise((r) => setTimeout(r, 1500));
  await route.continue();
});
// A を送信待ちに積んでから再送させ、再送の間に B を送信待ちへ積む(圏外で押したのと同じ)
await m.evaluate((id) => {
  localStorage.setItem("todo:queue", JSON.stringify([{ id, patch: { status: "done" }, at: new Date().toISOString() }]));
  window.dispatchEvent(new Event("online"));
}, a.id);
await m.waitForTimeout(500);
await m.evaluate((id) => {
  const q = JSON.parse(localStorage.getItem("todo:queue") ?? "[]");
  q.push({ id, patch: { status: "done" }, at: new Date().toISOString() });
  localStorage.setItem("todo:queue", JSON.stringify(q));
}, b.id);
await m.waitForTimeout(3500);
check("queue: 再送の間に積んだ B も送られる", (await statusOf(b.id)) === "done", await statusOf(b.id));
check("queue: A も送られる", (await statusOf(a.id)) === "done");
check("queue: 送信待ちは空になる", (await m.evaluate(() => localStorage.getItem("todo:queue"))) === null);
await m.unroute(`**/api/tasks/${a.id}`);

// --- 圏外で追加した物は送信待ちに積み、つながったら追加する。下書きは再読込でも消えない
await m.goto(`${B}/`);
await m.waitForTimeout(1000);
await m.locator(".add-fab").tap();
await m.waitForSelector(".mqa-modal");
await m.locator(".mqa-input").fill("圏外で思いついた発注 @ai");
await m.reload();
await m.waitForTimeout(1000);
await m.locator(".add-fab").tap();
await m.waitForSelector(".mqa-modal");
check("draft: 再読込しても下書きが残る", (await m.locator(".mqa-input").inputValue()) === "圏外で思いついた発注 @ai");
check("draft: 読み取った内容をチップで出す", (await m.locator(".mqa-parsed .chip", { hasText: "AIへ" }).count()) === 1);
await ctx.setOffline(true);
await m.locator(".mqa-modal button[type=submit]").click();
await m.waitForTimeout(500);
check("offline add: 送信待ちのトースト", ((await m.locator(".app-toast").first().textContent()) ?? "").includes("送信待ち"));
// 送信待ちの追加は一覧の上に薄く出す(出ないと同じ思いつきをもう一度追加しやすい)
check("offline add: 送信待ちの追加を一覧に出す", ((await m.locator(".queued-adds").textContent().catch(() => "")) ?? "").includes("圏外で思いついた発注"));
await ctx.setOffline(false);
await m.evaluate(() => window.dispatchEvent(new Event("online")));
await m.waitForTimeout(2500);
const added = (await api("/api/tasks?view=all")).tasks.find((t) => t.title === "圏外で思いついた発注");
check("offline add: つながったら追加される", !!added && added.assigneeType === "ai", JSON.stringify(added?.title));

// --- 他者待ちへの追加は、誰(何)を待つかを書くまで送れない
await m.locator(".add-fab").tap();
await m.waitForSelector(".mqa-modal");
await m.locator(".mqa-input").fill("見積りの返事");
// 置き場は「ほか」の行から選ぶ
await m.locator(".mqa-row[aria-label=そのほか] .mqa-chip", { hasText: "置き場" }).tap();
await m.locator(".mqa-panel .mqa-chip", { hasText: "待ち" }).tap();
const submitBtn = m.locator(".mqa-modal button[type=submit]");
check("waiting_ext add: 待ち相手が空なら送れない", await submitBtn.isDisabled());
await m.locator(".mqa-panel .mqa-field").fill("A社の田中さん");
await submitBtn.click();
await m.waitForTimeout(1200);
const ext = (await api("/api/tasks?view=all")).tasks.find((t) => t.title === "見積りの返事");
// 24回目: 他者待ちは「Todo + 待ち相手」で持つ
check("waiting_ext add: 待ち相手つきで待ちに入る", ext?.status === "todo" && ext?.waitingFor === "A社の田中さん", JSON.stringify([ext?.status, ext?.waitingFor]));

// --- 前の版で積んだ番号の無い送信待ちも、送った後に消える(読むたびに番号が変わり、送り続けていた)
const old1 = (await api("/api/tasks?view=all")).tasks.find((t) => t.status === "todo");
if (old1) {
  await m.evaluate((id) => {
    localStorage.setItem("todo:queue", JSON.stringify([{ id, patch: { priority: 1 }, at: new Date().toISOString() }]));
    window.dispatchEvent(new Event("online"));
  }, old1.id);
  await m.waitForTimeout(2000);
  check("legacy queue: 番号の無い項目も送って消える", (await m.evaluate(() => localStorage.getItem("todo:queue"))) === null);
}

// --- オフラインの検収・画面: 無反応や「読み込み中…」のままにしない
await ctx.setOffline(true);
await m.goto(`${B}/review`).catch(() => {});
await ctx.setOffline(false);
const rv = await ctx.newPage();
await rv.goto(`${B}/review`);
await rv.waitForTimeout(1200);
if (await rv.locator(".btn.approve").count()) {
  await ctx.setOffline(true);
  await rv.locator(".btn.approve").first().click();
  await rv.waitForTimeout(600);
  check("offline review: 承認を押すと失敗を知らせる", ((await rv.locator(".app-toasts.top").textContent()) ?? "").includes("オフライン"));
  await ctx.setOffline(false);
} else {
  console.log("SKIP 検収待ちが無い");
}

await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
