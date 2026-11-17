import { chromium } from "playwright-core";
// #711: 週のタイムラインにも、今の時刻の赤い線を引く。日表示と同じく、今日の列にだけ引き、1分ごとに動かす。
// 0時を過ぎたら次の日の列へ移る。今日を含まない週には引かない。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };

// 2031/5/14(水) 10:30 の時計で開く。週の表示の1分は PX_PER_MIN(画面の値)から読む
const NOW = new Date(2031, 4, 14, 10, 30, 0);
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const errors = [];
const open = async (viewport, extra = {}) => {
  const ctx = await browser.newContext({ viewport, ...extra });
  await ctx.clock.install({ time: NOW });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${B}/timeline?mode=week`);
  await p.locator(".cal-week-scroll").waitFor({ timeout: 10_000 });
  await p.waitForTimeout(800);
  return { ctx, p };
};
// 線の位置を、今日の列の上端からの分で読む(列の高さ = 24時間)
const lineAt = (p) =>
  p.evaluate(() => {
    const line = document.querySelector(".cal-day-col .cal-now-line");
    if (!line) return null;
    const col = line.closest(".cal-day-col");
    const per = col.getBoundingClientRect().height / (24 * 60);
    return { day: col.getAttribute("data-day"), min: Math.round((line.getBoundingClientRect().top - col.getBoundingClientRect().top) / per), count: document.querySelectorAll(".cal-now-line").length, width: line.getBoundingClientRect().width, colWidth: col.getBoundingClientRect().width };
  });

// PC: 今日の列に1本だけ。10:30 の所に、列の幅いっぱいに引く
{
  const { ctx, p } = await open({ width: 1280, height: 900 });
  const at = await lineAt(p);
  check("pc: one red line in the week", at?.count === 1, JSON.stringify(at));
  check("pc: the line is in today's column", at?.day === "2031-05-14", JSON.stringify(at));
  check("pc: the line sits at 10:30", !!at && Math.abs(at.min - 630) <= 1, JSON.stringify(at));
  check("pc: the line spans the whole column", !!at && Math.abs(at.width - at.colWidth) <= 2, JSON.stringify(at));
  const color = await p.locator(".cal-now-line").evaluate((el) => getComputedStyle(el).backgroundColor);
  const dayColor = await p.evaluate(() => {
    const probe = document.createElement("div");
    probe.className = "now-line";
    document.body.appendChild(probe);
    const c = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return c;
  });
  check("pc: the line is the same red as the day view", color === dayColor && color !== "rgba(0, 0, 0, 0)", `${color} / ${dayColor}`);
  await p.evaluate(() => {
    const line = document.querySelector(".cal-now-line");
    line?.scrollIntoView({ block: "center" });
  });
  await p.screenshot({ path: `${SP}/nl711-pc.png` });
  // 1分ごとに動く
  await ctx.clock.runFor(5 * 60_000);
  await p.waitForTimeout(300);
  const later = await lineAt(p);
  check("pc: the line moves with the clock", !!later && Math.abs(later.min - 635) <= 1, JSON.stringify(later));
  // 線は押す邪魔をしない(線の上を押すと、その時刻の下書きが開く)
  const box = await p.locator(".cal-now-line").boundingBox();
  await p.mouse.click(box.x + box.width / 2, box.y + 1);
  await p.waitForTimeout(300);
  check("pc: clicking on the line still opens a draft in the column", (await p.locator(".cal-draft").count()) === 1);
  await p.keyboard.press("Escape");
  // 前の週には引かない
  await p.getByRole("button", { name: /前の週|前へ|‹|◀/ }).first().click().catch(() => {});
  await p.waitForTimeout(600);
  const days = await p.locator(".cal-day-col").evaluateAll((els) => els.map((e) => e.getAttribute("data-day")));
  if (!days.includes("2031-05-14")) check("pc: no line in a week without today", (await p.locator(".cal-now-line").count()) === 0, days.join(","));
  else check("pc: moved to the previous week", false, days.join(","));
  await ctx.close();
}
// 0時を過ぎると、線は次の日の列の 0:00 の近くへ移る
{
  const { ctx, p } = await open({ width: 1280, height: 900 });
  await ctx.clock.runFor((13 * 60 + 31) * 60_000);
  await p.waitForTimeout(300);
  const at = await lineAt(p);
  check("pc: after midnight the line moves to the next day's column", at?.day === "2031-05-15" && Math.abs(at.min - 1) <= 1, JSON.stringify(at));
  await ctx.close();
}
// スマホ: 狭い列でも同じく引き、横にはみ出さない
{
  const { ctx, p } = await open({ width: 430, height: 873 }, { isMobile: true, hasTouch: true });
  const at = await lineAt(p);
  check("phone: the line is in today's column at 10:30", at?.day === "2031-05-14" && Math.abs(at.min - 630) <= 1, JSON.stringify(at));
  check("phone: no horizontal overflow", (await p.evaluate(() => document.documentElement.scrollWidth)) <= 430);
  await p.screenshot({ path: `${SP}/nl711-phone.png` });
  await ctx.close();
}

// 時計を止めると、サーバーの描いた日付と食い違い、React が #418 を出す。時計を止めたテストだけの事なので、除いて数える
const real = errors.filter((e) => !/Minified React error #418/.test(e));
check("no page errors", real.length === 0, real.join(" | "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
