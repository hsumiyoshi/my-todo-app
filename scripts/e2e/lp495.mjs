import { chromium } from "playwright-core";
// #495: ライフプランのお金の見通し。残高・手取り・生活費・年金・学校を入れると、年表の各年に残高と教育費が出る。
// 家計アプリの下書きは、つなぎ先が無い時は理由を出し、読めた時は欄を埋めるだけで残さない。金額はすべて作り物。scripts/e2e/run.sh から起動する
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
// 人間の画面と同じく、ページの中から家族を足す
await p.evaluate(async () => {
  const add = (body) => fetch("/api/lifeplan", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  await add({ name: "テスト本人", relation: "本人", birthYm: "1990-06" });
  await add({ name: "テスト子", relation: "子", birthYm: "2020-05" });
});
await p.reload();
const money = p.locator("section[aria-label='お金の見通し']");
await money.waitFor();
check("money starts empty", ((await money.textContent()) ?? "").includes("まだ金額を入れていません"));
check("the roadmap shows no money before amounts are entered", (await p.locator(".lp-money").count()) === 0);
check("pensions are asked for the self only (no spouse yet)", (await money.getByLabel("テスト本人の年金の年額").count()) === 1 && (await money.getByLabel("テスト子の年金の年額").count()) === 0);

// 家計アプリのつなぎ先が無い時は、理由を出す
await money.getByRole("button", { name: "家計アプリから下書きを読む" }).click();
await money.locator(".lp-error").waitFor();
check("without the kakei settings the reason is shown", ((await money.locator(".lp-error").textContent()) ?? "").includes("まだ設定されていません"));

// 家計アプリが答えた時は、欄を埋めるだけで残さない(画面の口を差し替えて確かめる)
await p.route("**/api/lifeplan/kakei", (route) =>
  route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ draft: { asOf: "2026-11-04", from: "2025-11", to: "2026-10", balances: { cash: 1_000_000, reserves: 200_000, investments: 300_000, loans: 400_000 }, income: 5_000_000, living: 3_000_000 } }),
  }),
);
await money.getByRole("button", { name: "家計アプリから下書きを読む" }).click();
await money.locator(".lp-draft-note").waitFor();
check("the draft fills the fields in 万円", (await money.getByLabel("現金・預金").inputValue()) === "100" && (await money.getByLabel("借入(引く)").inputValue()) === "40" && (await money.getByLabel("年間の生活費(教育費を除く)").inputValue()) === "300");
check("the draft note says the expense includes current education costs", ((await money.locator(".lp-draft-note").textContent()) ?? "").includes("教育費も入っています"));
const before = await p.evaluate(async () => (await fetch("/api/lifeplan")).json());
check("the draft is not saved by itself", before.money === null, JSON.stringify(before.money));
check("the roadmap previews the money while editing", (await p.locator(".lp-money").count()) > 0);

// 年金と学校を選んで残す
await money.getByLabel("テスト本人の年金の年額").fill("180");
await money.getByLabel("テスト子の高校").selectOption("private");
await money.getByRole("button", { name: "残す" }).click();
await p.getByText("お金の見通しを残しました").waitFor();
const saved = await p.evaluate(async () => (await fetch("/api/lifeplan")).json());
check("the settings are saved in yen", saved.money?.balances?.cash === 1_000_000 && saved.money?.living === 3_000_000 && saved.money?.pensions?.["1"]?.annual === 1_800_000 && saved.money?.schools?.["2"]?.high === "private", JSON.stringify(saved.money));
await p.reload();
await money.waitFor();
check("the saved values come back after reload", (await money.getByLabel("現金・預金").inputValue()) === "100" && (await money.getByLabel("テスト子の高校").inputValue()) === "private");
const y2036 = p.locator("#y2036 .lp-money");
check("a private high school year shows its education cost", ((await y2036.textContent()) ?? "").includes("教育費 118万円"), (await y2036.textContent()) ?? "");
const y2055 = p.locator("#y2055 .lp-money");
check("the pension year shows the pension", ((await y2055.textContent()) ?? "").includes("年金 180万円"), (await y2055.textContent()) ?? "");
const sum = money.locator("[aria-label='見通しのまとめ']");
// 見通しは今年から始まる。残高が一番少ないのは、その最初の年
const year = Number(saved.today.slice(0, 4));
check("the lowest year is shown", ((await sum.textContent()) ?? "").includes(`残高が一番少ないのは ${year}年(テスト本人 ${year - 1990}歳)`), (await sum.textContent()) ?? "");
check("the lowest year is marked in the roadmap", (await p.locator(`#y${year} .lp-money.is-low`).count()) === 1);
await p.screenshot({ path: `${SP}/lp495.png`, fullPage: false });

// 書きかけで残高がマイナスになると知らせ、「残した値に戻す」で戻る
await money.getByLabel("年間の生活費(教育費を除く)").fill("1000");
check("a minus balance is warned while editing", ((await sum.textContent()) ?? "").includes(`${year}年に残高がマイナスになります`) && ((await money.textContent()) ?? "").includes("まだ残していません"));
check("the minus year is marked red in the roadmap", (await p.locator(`#y${year} .lp-money.is-minus`).count()) === 1);
await money.getByLabel("年間の生活費(教育費を除く)").fill("三百");
check("an unreadable field is named", ((await money.locator(".lp-error").textContent()) ?? "").includes("年間の生活費"));
await money.getByRole("button", { name: "残した値に戻す" }).click();
check("reset brings back the saved value", (await money.getByLabel("年間の生活費(教育費を除く)").inputValue()) === "300");

// AIの鍵では読めず、書けない
const ai = { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "e2e:seed" };
const put = await ctx.request.put(`${B}/api/lifeplan/money`, { headers: ai, data: { income: 1 } });
check("AI keys cannot write the money", put.status() === 403, String(put.status()));
const kk = await ctx.request.get(`${B}/api/lifeplan/kakei`, { headers: ai });
check("AI keys cannot ask the kakei app", kk.status() === 403, String(kk.status()));
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail === 0 ? "ALL PASS" : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
