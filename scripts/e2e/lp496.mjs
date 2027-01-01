import { chromium } from "playwright-core";
// #496: ライフプランの働き方の案。ひな形から案を足して残し、表とグラフで今のままと比べ、今年の案を選ぶ。年表に重ねる案も切り替える。
// 金額と名前はすべて作り物。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, timezoneId: "Asia/Tokyo" });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));
await p.goto(`${B}/lifeplan`);
await p.getByText("まず本人を足してください").waitFor({ timeout: 10_000 });
await p.evaluate(async () => {
  const send = (url, method, body) => fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  await send("/api/lifeplan", "POST", { name: "テスト本人", relation: "本人", birthYm: "1990-06" });
  await send("/api/lifeplan/money", "PUT", { balances: { cash: 10_000_000 }, income: 6_000_000, living: 5_000_000, retireAge: 65 });
});
await p.reload();
const sec = p.locator("section[aria-label='働き方の案']");
await sec.waitFor();
const thisYear = Number((await p.evaluate(async () => (await fetch("/api/lifeplan")).json())).today.slice(0, 4));

// ひな形から「週4日にする」を足す(来年から80%)
await sec.getByRole("button", { name: "週4日にする" }).click();
check("the preset fills a plan", (await sec.getByLabel("案1の名前").inputValue()) === "週4日にする" && (await sec.getByLabel("案1の区切り1の割合").inputValue()) === "80" && (await sec.getByLabel("案1の区切り1の始まりの年").inputValue()) === String(thisYear + 1));
check("an unsaved plan is marked", ((await sec.textContent()) ?? "").includes("まだ残していません"));
const table = sec.getByRole("table", { name: "案ごとの残高の比べ" });
// 行ごとに、セルを「 | 」でつないで読む
const rows = async () => table.locator("tbody tr").evaluateAll((trs) => trs.map((tr) => [...tr.children].map((c) => (c.textContent ?? "").trim()).join(" | ")));
const cell = (row, i) => row.split(" | ")[i];
check("the table compares the plan with the current way", (await rows()).length === 2 && (await rows())[0].startsWith("今のまま"), JSON.stringify(await rows()));
await sec.getByRole("button", { name: "案を残す" }).click();
await p.getByText("案を残しました").waitFor();

// 2つ目の案(数か月休む)を足して残し、読み直しても残っている
await sec.getByRole("button", { name: "数か月休む" }).click();
await sec.getByLabel("案2の区切り1の割合").fill("0");
await sec.getByRole("button", { name: "案を残す" }).click();
await p.getByText("案を残しました").first().waitFor();
await p.reload();
await sec.waitFor();
check("both plans come back after reload", (await sec.getByLabel("案1の名前").inputValue()) === "週4日にする" && (await sec.getByLabel("案2の名前").inputValue()) === "数か月休む" && (await sec.getByLabel("案2の区切り1の割合").inputValue()) === "0");
const r = await rows();
check("three rows: current way and two plans", r.length === 3 && r[1].startsWith("週4日にする") && r[2].startsWith("数か月休む"), JSON.stringify(r));
// 65歳(2055年)の終わりの残高。今のまま: 1000万 + 100万×今年から2054年までの年数 − 500万。週4日: 今年は +100万、来年から毎年 −20万
const years = 2054 - thisYear + 1;
const yen = (man) => `${man.toLocaleString("ja-JP")}万円`;
check("the table shows the balance at 65", cell(r[0], 2) === yen(500 + 100 * years) && cell(r[1], 2) === yen(600 - 20 * (years - 1)), JSON.stringify(r));

// グラフ: 凡例と線が3つ。触れると、その年の3つの残高を出す
const chart = sec.locator(".lp-chart");
check("the chart has a legend and a line per plan", (await chart.locator(".lp-chart-legend li").count()) === 3 && (await chart.locator("polyline").count()) === 3);
await chart.locator("svg").scrollIntoViewIfNeeded();
const box = await chart.locator("svg").boundingBox();
await p.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
const tip = chart.locator(".lp-chart-tip");
await tip.waitFor();
check("hovering reads every plan at that year", (await tip.locator("span").count()) >= 3 && /\d{4}年/.test((await tip.textContent()) ?? ""), (await tip.textContent()) ?? "");
await chart.locator("svg").focus();
await p.keyboard.press("ArrowRight");
check("the keyboard moves the year", ((await tip.textContent()) ?? "").length > 0);
await p.screenshot({ path: `${SP}/lp496.png`, fullPage: false });

// 今年は週4日にする: 印が付き、記録に残り、年表とまとめがその案になる
await sec.getByRole("button", { name: `${thisYear}年は週4日にするにする` }).click();
await sec.locator("tr.is-chosen").waitFor();
check("the chosen plan is marked", ((await sec.locator("tr.is-chosen").textContent()) ?? "").includes("週4日にする"));
check("the choice is recorded by year", ((await sec.locator(".lp-choices").textContent()) ?? "").includes(`${thisYear}年 週4日にする`));
const note = p.locator(".lp-plan-note");
check("the roadmap follows the chosen plan", ((await note.textContent()) ?? "").includes("週4日にする"));
const nextYear = p.locator(`#y${thisYear + 1} .lp-money`);
const withPlan = (await nextYear.textContent()) ?? "";
await sec.getByLabel("今のままを年表に出す").check();
await p.waitForTimeout(300);
const withBase = (await nextYear.textContent()) ?? "";
check("switching the roadmap plan changes the yearly money", withPlan !== withBase && (await note.count()) === 0, `${withPlan} / ${withBase}`);

// 区切りの年が逆なら、残す時に理由を出す
await sec.getByLabel("案2の区切り1の終わりの年").fill(String(thisYear));
await sec.getByLabel("案2の区切り1の始まりの年").fill(String(thisYear + 5));
await sec.getByRole("button", { name: "案を残す" }).click();
await sec.locator(".lp-error").waitFor();
check("a reversed period is refused with a reason", ((await sec.locator(".lp-error").textContent()) ?? "").includes("終わりの年"));

// AIの鍵では書けない
const ai = await ctx.request.put(`${B}/api/lifeplan/plans`, { headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "e2e:seed" }, data: { plans: [] } });
check("AI keys cannot write the plans", ai.status() === 403, String(ai.status()));
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail === 0 ? "ALL PASS" : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
