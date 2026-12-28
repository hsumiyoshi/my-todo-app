import { chromium } from "playwright-core";
// #331: ホライズンの「日付の点検」。予定日・締切の抜けを数え、押すとその抜けだけに絞り、その場でやる日を決められる。
// scripts/e2e/run.sh から起動する
const __E2E = {
  base: process.env.E2E_BASE ?? "http://127.0.0.1:4024",
  password: process.env.E2E_PASSWORD ?? "testpass",
  token: process.env.E2E_TOKEN ?? "testtoken",
  out: new URL("./out", import.meta.url).pathname,
  chromium: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium",
};
const B = __E2E.base;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const H = { Authorization: `Bearer ${__E2E.token}`, "content-type": "application/json" };
const api = async (m, p, b) => (await fetch(B + p, { method: m, headers: H, body: b ? JSON.stringify(b) : undefined })).json();
const fmt = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const day = (n) => fmt(new Date(Date.now() + n * 86400_000));
const today = day(0);
const tomorrow = day(1);

const browser = await chromium.launch({ executablePath: __E2E.chromium });
const p = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
// #1781: 日付の点検は、PC でもふだんは1行。このテストは開いた中身を見るので、開いた事にしておく
await p.context().addInitScript(() => { try { localStorage.setItem("todo:home-fold:dates", "1"); } catch { /* 覚えられない時は、そのまま */ } });
await p.context().request.post(`${B}/api/login`, { data: { password: __E2E.password } });
const count = async (label) => {
  const item = p.locator(".date-check-item", { hasText: label });
  return (await item.count()) ? Number(await item.locator("b").textContent()) : 0;
};
const home = async () => {
  await p.goto(`${B}/`);
  await p.waitForSelector(".horizon-group, .empty");
  await p.waitForTimeout(500);
};

await home();
const dueOnly0 = await count("締切だけ");
const none0 = await count("どちらも無い");

// 締切だけ(Todo・Backlog)、どちらも無い、両方ある、を作る。締切は先(畳んだ「それ以降」に入る)。
// 人間の起票にするため、ログインした画面の中から送る
const mk = async (title, extra) =>
  (
    await p.evaluate(
      async (body) => (await fetch("/api/tasks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json(),
      { title, status: "todo", ...extra }
    )
  ).task;
const a = await mk("D331 締切だけのTodo", { dueDate: day(30) });
const b = await mk("D331 締切だけのBacklog", { status: "backlog", dueDate: day(31) });
const c = await mk("D331 どちらも無い", {});
const both = await mk("D331 両方ある", { scheduledDate: day(29), dueDate: day(30) });
const tight = await mk("D331 締切が今日", { dueDate: today });
const ai = await mk("D331 AIの締切だけ", { dueDate: day(30), assigneeType: "ai" });

await home();
check("締切だけを数える(Todo・Backlog。AI担当は数えない)", (await count("締切だけ")) === dueOnly0 + 3, `${dueOnly0} → ${await count("締切だけ")}`);
check("どちらも無いを数える", (await count("どちらも無い")) === none0 + 1);

await p.locator(".date-check-item", { hasText: "締切だけ" }).click();
await p.waitForTimeout(300);
const ids = await p.locator(".horizon-group .task-id").allTextContents();
check("押すと締切だけに絞る", [a, b, tight].every((t) => ids.includes(`#${t.seq}`)), ids.join(" "));
check("両方ある物・AI担当・どちらも無い物は出さない", ![both, ai, c].some((t) => ids.includes(`#${t.seq}`)));
check("絞っている間は「それ以降」も開く", (await p.locator(".horizon-head.later").getAttribute("aria-expanded")) === "true");
check("押した印が付く", (await p.locator(".date-check-item.on").getAttribute("aria-pressed")) === "true");

const rowOf = (t) => p.locator(".row-wrap", { has: p.locator(".task-id", { hasText: `#${t.seq}` }) });
const tightBtns = rowOf(tight).locator(".pick-do button");
check("締切が今日の物は、明日以降を選べない", (await tightBtns.filter({ hasText: "今日" }).isEnabled()) && (await tightBtns.filter({ hasText: "明日" }).isDisabled()));

// 絞った直後は並びが替わったばかりなので、押下を受け付けるまで待つ(27回目の useSettleGuard。0.7秒)
await p.waitForTimeout(800);
await rowOf(a).locator(".pick-do button", { hasText: "明日" }).click();
await p.waitForTimeout(1200);
const aAfter = (await api("GET", `/api/tasks/${a.id}`)).task;
check("「明日」でやる日を決める", aAfter.scheduledDate === tomorrow, aAfter.scheduledDate);
check("締切は変えない", aAfter.dueDate === day(30));
check("決めた物は絞った一覧から外れる", (await rowOf(a).count()) === 0);
check("件数が1つ減る", (await count("締切だけ")) === dueOnly0 + 2);

await p.locator(".date-check-clear").click();
await p.waitForTimeout(300);
check("「すべて表示」で戻す", (await p.locator(".date-check-item.on").count()) === 0 && (await p.locator(".pick-do").count()) === 0);
await p.screenshot({ path: `${__E2E.out}/d331-pc.png` });
await p.locator(".date-check-fold").click();
const line = p.locator(".date-check.folded");
await line.waitFor({ timeout: 5000 }).catch(() => {});
check("PC も「1行にする」で1行になり、数だけ残る", (await p.locator(".date-check-item").count()) === 0 && Number(await line.locator(".nav-count").textContent()) >= 4, await line.textContent());

// スマホ: 帯が出て、絞った時の「やる日」が指で押せる大きさ
const mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
// #1597: スマホのホライズンは、目標・AIのおすすめ・日付の点検を1行にたたむ(覚えていない時)。このテストは開いた中身を見るので、開いた事にしておく
await mctx.addInitScript((() => { try { for (const k of ["goals", "suggest", "dates"]) localStorage.setItem(`todo:home-fold:${k}`, "1"); } catch { /* 覚えられない時は、そのまま */ } }));
const m = await mctx.newPage();
await m.context().request.post(`${B}/api/login`, { data: { password: __E2E.password } });
await m.goto(`${B}/`);
await m.waitForSelector(".date-check");
await m.locator(".date-check-item", { hasText: "どちらも無い" }).tap();
await m.waitForTimeout(300);
const btn = m.locator(".row-wrap", { has: m.locator(".task-id", { hasText: `#${c.seq}` }) }).locator(".pick-do button").first();
const box = await btn.boundingBox();
check("スマホ: やる日のボタンが押せる大きさ", !!box && box.height >= 30, JSON.stringify(box));
const overflow = await m.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
check("スマホ: 横にはみ出さない", overflow <= 0, String(overflow));
await m.screenshot({ path: `${__E2E.out}/d331-phone.png` });

await browser.close();
console.log(fail ? `${fail} FAILED` : "ALL PASS");
process.exit(fail ? 1 : 0);
