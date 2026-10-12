import { chromium } from "playwright-core";
// 25回目: 圏外・遅い回線でも、日表示の枠を描いたまま横に払ってめくれる。scripts/e2e/run.sh から起動する
const __E2E = {
  base: process.env.E2E_BASE ?? "http://127.0.0.1:4024",
  password: process.env.E2E_PASSWORD ?? "testpass",
  token: process.env.E2E_TOKEN ?? "testtoken",
  chromium: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium",
};

const B = __E2E.base;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };

const browser = await chromium.launch({ executablePath: __E2E.chromium });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await ctx.request.post(`${B}/api/login`, { data: { password: __E2E.password } });
const m = await ctx.newPage();
const cdp = await ctx.newCDPSession(m);

// 格子の上を右から左へ払う(次の日へ)
const swipeNext = async () => {
  const box = await m.locator(".timeline-scroll").boundingBox();
  const y = box.y + 120;
  const touch = (type, x) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
  await touch("touchStart", 330);
  for (const x of [300, 250, 200, 150]) await touch("touchMove", x);
  await touch("touchEnd", 150);
};
const label = () => m.locator(".timeline-pane .date-label").first().textContent();

await m.goto(`${B}/timeline`);
await m.locator(".timeline-scroll").waitFor();
await m.waitForTimeout(800);
const day0 = await label();

// 圏外で次の日へ: 「読み込み中…」で固まらず、未取得と出して枠は残す
await ctx.setOffline(true);
await swipeNext();
await m.waitForTimeout(1200);
const day1 = await label();
check("offline swipe: 日付が進む", day1 !== day0, `${day0} -> ${day1}`);
const note = await m.locator(".timeline-loading").textContent().catch(() => "");
check("offline swipe: 未取得と知らせる", /オフライン/.test(note ?? ""), note);
// 圏外のままもう一度払っても進む(枠ごと消えると、スワイプを受ける要素が無かった)
await swipeNext();
await m.waitForTimeout(1200);
const day2 = await label();
check("offline swipe: 続けて払っても進む", day2 !== day1, `${day1} -> ${day2}`);

// つながったら見回りを待たずに読み直し、知らせを消す
await ctx.setOffline(false);
await m.evaluate(() => window.dispatchEvent(new Event("online")));
await m.waitForTimeout(1500);
check("online: 知らせが消える", (await m.locator(".timeline-loading").count()) === 0);

// 遅い回線: 読み込み中にもう一度払っても指を受ける
await m.route("**/api/tasks?view=timeline*", async (route) => {
  await new Promise((r) => setTimeout(r, 3000));
  await route.continue().catch(() => {});
});
const s0 = await label();
await swipeNext();
await m.waitForTimeout(400);
await swipeNext();
await m.waitForTimeout(400);
const s2 = await label();
check("slow swipe: 読み込み中の2回目も受ける", s2 !== s0 && s2 !== (await (async () => s0)()), `${s0} -> ${s2}`);
const loadingNote = await m.locator(".timeline-loading").textContent().catch(() => "");
check("slow swipe: 読み込み中と出す", /読み込み中/.test(loadingNote ?? ""), loadingNote);

await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
