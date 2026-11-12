import { chromium } from "playwright-core";
// #494: ライフプランの棚卸し。問いを貼り、本人と配偶者が年ごとに答え、前の年の答えと並べて見る。1週間の時間の使い方も残す。
// 問いと答えはすべて作り物。scripts/e2e/run.sh から起動する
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
  const add = (body) => fetch("/api/lifeplan", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  await add({ name: "テスト本人", relation: "本人", birthYm: "1990-06" });
  await add({ name: "テスト配偶者", relation: "配偶者", birthYm: "1991-02" });
  await add({ name: "テスト子", relation: "子", birthYm: "2020-05" });
});
await p.reload();
const rv = p.locator("section[aria-label='棚卸し']");
await rv.getByText("まず問いを貼ってください").waitFor();
const thisYear = Number((await rv.locator(".lp-year-pick b").textContent()).replace("年", ""));
check("the review opens on this year", thisYear === new Date().getFullYear(), String(thisYear));
check("only the self and the spouse answer", (await rv.getByRole("group", { name: "答える人" }).getByRole("button").allTextContents()).join(",") === "テスト本人,テスト配偶者");

// 問いを貼る(頭の番号と記号は落とす)
await rv.getByLabel("問いを貼る").fill("1. 問いA\n2) 問いB\n・問いC\n\n");
check("pasted lines are counted", ((await rv.textContent()) ?? "").includes("3問を足します"));
await rv.getByRole("button", { name: "問いを残す" }).click();
await rv.locator(".lp-qa").waitFor();
check("the questions are numbered without the pasted marks", (await rv.locator(".lp-q").allTextContents()).join("|") === "Q1. 問いA|Q2. 問いB|Q3. 問いC", (await rv.locator(".lp-q").allTextContents()).join("|"));

// 本人が答える(離れると残る)
const answer = async (label, text) => {
  const box = rv.getByLabel(label);
  await box.fill(text);
  await box.blur();
  await p.waitForTimeout(600);
};
await answer("Q1. 問いA", "本人の今年の答え");
await answer("Q2. 問いB", "外す前の答え");
// 配偶者に切り替える
await rv.getByRole("button", { name: "テスト配偶者" }).click();
check("the spouse note says the human enters it", ((await rv.textContent()) ?? "").includes("テスト配偶者の答えは、あなたが代わりに入れます"));
check("the spouse starts empty", (await rv.getByLabel("Q1. 問いA").inputValue()) === "");
await answer("Q1. 問いA", "配偶者の今年の答え");
// 前の年に答える
await rv.getByRole("button", { name: "テスト本人" }).click();
await rv.getByRole("button", { name: "前の年" }).click();
await rv.getByText(`テスト本人の${thisYear - 1}年`).waitFor();
await answer("Q1. 問いA", "本人の去年の答え");
check("next year can be opened from last year", await rv.getByRole("button", { name: "次の年" }).isEnabled());
await rv.getByRole("button", { name: "次の年" }).click();
await rv.getByText(`テスト本人の${thisYear}年`).waitFor();
check("this year's answer comes back", (await rv.getByLabel("Q1. 問いA").inputValue()) === "本人の今年の答え");
check("last year's answer is shown under the question", ((await rv.locator(".lp-qa li").first().locator(".lp-prev").textContent()) ?? "").includes(`${thisYear - 1}年: 本人の去年の答え`));
check("next year beyond this year is disabled", await rv.getByRole("button", { name: "次の年" }).isDisabled());

// 問いを直す: 問いCを上へ、問いBを外す
await rv.getByRole("button", { name: "問いを直す" }).click();
await rv.getByRole("button", { name: "問い3を上へ" }).click();
await rv.getByRole("button", { name: "問い3を外す" }).click();
await rv.getByRole("button", { name: "問いを残す" }).click();
await rv.locator(".lp-qa").waitFor();
check("questions are reordered and removed", (await rv.locator(".lp-q").allTextContents()).join("|") === "Q1. 問いA|Q2. 問いC", (await rv.locator(".lp-q").allTextContents()).join("|"));
check("answers survive the edit", (await rv.getByLabel("Q1. 問いA").inputValue()) === "本人の今年の答え");
const retired = rv.locator(".lp-retired");
await retired.locator("summary").click();
check("a removed question keeps its answer readable", ((await retired.textContent()) ?? "").includes("問いB") && ((await retired.textContent()) ?? "").includes("外す前の答え"));

// 1週間の時間の使い方
await rv.getByLabel("仕事の時間").fill("45");
await rv.getByLabel("睡眠の時間").fill("49");
await rv.getByLabel("睡眠の時間").blur();
await p.waitForTimeout(600);
// 重い時は、合計の描き直しが遅れる(1つ目の欄だけの合計が見えた)。合計が揃うのを待ってから確かめる
await rv.getByLabel("時間の合計").filter({ hasText: "合計 94時間" }).waitFor({ timeout: 5_000 }).catch(() => {});
check("the total and the gap from 168 hours are shown", ((await rv.getByLabel("時間の合計").textContent()) ?? "").includes("合計 94時間(1週間の168時間より74時間少ない)"), (await rv.getByLabel("時間の合計").textContent()) ?? "");
await p.reload();
await rv.locator(".lp-qa").waitFor();
check("the time use is saved", (await rv.getByLabel("仕事の時間").inputValue()) === "45");
await p.screenshot({ path: `${SP}/lp494.png`, fullPage: false });

// AIの鍵では読めない
const ai = await ctx.request.get(`${B}/api/lifeplan/review?year=${thisYear}`, { headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "e2e:seed" } });
check("AI keys cannot read the answers", ai.status() === 403, String(ai.status()));
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail === 0 ? "ALL PASS" : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
