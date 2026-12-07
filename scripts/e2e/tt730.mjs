import { chromium } from "playwright-core";
// #730: 今日の3つ。ホームとAI画面の一番上のカード。朝は案を押して選び「これでいく」、日中は印、
// 夜(22時〜翌4時)は「今日をしめる」(行き先・書き出し・気分)、月曜(か、その週に初めて開いた朝)は今週の目標。
// 今年の目標はライフプランの画面。テーマはテーマの枠の設定を使い、終わったら戻す。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];
const jst = (offsetDays, hh, mm = 0) => {
  const d = new Date(Date.now() + offsetDays * 86_400_000).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
  return { date: d, at: new Date(`${d}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00+09:00`) };
};
const TODAY = jst(0, 8);
const NIGHT = jst(0, 23);
const NEXT = jst(1, 8);
const year = TODAY.date.slice(0, 4);
const md = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 }, timezoneId: "Asia/Tokyo" });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const cookie = (await ctx.cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
const human = async (method, path, data) => {
  const r = await fetch(`${B}${path}`, { method, headers: { Cookie: cookie, "content-type": "application/json" }, body: data ? JSON.stringify(data) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};

const original = (await human("GET", "/api/frames?only=settings")).json.settings;
await human("PUT", "/api/frames", {
  categories: [
    { id: "tt-robot", name: "TT730ロボ" },
    { id: "tt-home", name: "TT730家" },
  ],
  restId: null,
  rules: [
    { kind: "tag", value: "tt730r", categoryId: "tt-robot" },
    { kind: "plan", value: "TT730片付け", categoryId: "tt-home" },
  ],
  slots: [],
});
const made = [];
try {
  // ずっと前の締切にして、案の先頭3つに確実に入れる(案は、締切の古い順が先)
  for (const [title, due, extra] of [
    ["TT730 部品を選ぶ", "2020-01-01", { tags: ["tt730r"] }],
    ["【TT730片付け】棚を買う", "2020-01-02", {}],
    ["TT730 書類を出す", "2020-01-03", {}],
  ]) {
    // 20分にして、空きに詰める時に3つとも2時間の範囲に入るようにする
    made.push((await human("POST", "/api/tasks", { title, status: "todo", dueDate: due, estimateMin: 20, ...extra })).json.task);
  }
  // 今年の目標(段3)は、ライフプランの画面で書く
  await ctx.clock.setFixedTime(TODAY.at);
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${B}/lifeplan`);
  const yearInput = p.getByRole("textbox", { name: "TT730家の今年の目標" });
  await yearInput.waitFor({ timeout: 10_000 });
  await yearInput.fill("TT730 家を片付ける");
  await yearInput.press("Enter");
  await p.waitForTimeout(800);
  const yg = (await human("GET", `/api/three/goals?kind=year&period=${year}`)).json.goals;
  check("year: the yearly goal is saved per theme", yg.some((g) => g.category === "tt-home" && g.text === "TT730 家を片付ける"), JSON.stringify(yg));

  // 1. 朝: ホームの一番上に今日の3つ。上の3つが案。いちばん上が「いちばん大事」
  await p.goto(`${B}/`);
  const card = p.locator(".today-three");
  await card.waitFor({ timeout: 10_000 });
  check("morning: the heading is 今日の3つ", ((await card.locator(".three-heading").textContent()) ?? "") === "今日の3つ");
  const rows = card.locator(".three-list .three-row");
  check("morning: three suggested rows", (await rows.count()) === 3);
  const titles = async () => (await card.locator(".three-list .three-title").allTextContents()).map((t) => t.trim());
  check("morning: the oldest deadlines come first", JSON.stringify(await titles()) === JSON.stringify(made.map((t) => t.title)), JSON.stringify(await titles()));
  check("morning: the reason chip says the deadline is past", ((await rows.nth(0).textContent()) ?? "").includes("締切超過 1/1"));
  check("morning: the first row is the most important", (await rows.nth(0).locator(".three-top").count()) === 1);
  check("morning: the theme chip shows the theme", ((await rows.nth(0).textContent()) ?? "").includes("TT730ロボ"));

  // 2. 今週の目標(その週に初めて開いた朝)。今年の目標が候補に出る。押すと決まり、計画の段の下に目標の行が出る
  const week = p.locator(".three-week");
  check("week: the week goal section is shown on the first morning of the week", await week.isVisible());
  const homeRow = week.locator(".three-week-theme", { hasText: "TT730家" });
  check("week: the yearly goal is shown next to the theme", ((await homeRow.locator(".three-week-year").textContent()) ?? "").includes("TT730 家を片付ける"));
  // 候補の元のタスクは、「中身」で窓を開いて確かめられる(#1169)。札は押さないので、目標は決まらない
  await homeRow.getByRole("button", { name: /棚を買うの中身を見る$/ }).click();
  await p.locator(".task-modal").waitFor({ timeout: 10_000 });
  check("week: 中身 opens the candidate's task", (await p.locator(".task-modal .title-input").inputValue()).includes("棚を買う"));
  await p.locator(".modal-close").first().click();
  await p.locator(".task-modal").waitFor({ state: "detached", timeout: 10_000 });
  check("week: opening a candidate does not choose it", (await homeRow.locator(".three-week-set").count()) === 0);
  await homeRow.getByRole("button", { name: "TT730 家を片付ける" }).click();
  await homeRow.locator(".three-week-set").waitFor({ timeout: 10_000 });
  check("week: choosing a candidate sets the goal", ((await homeRow.locator(".three-week-set").textContent()) ?? "").includes("今週: TT730 家を片付ける"));
  check("week: the plan step shows the goal it serves", ((await rows.nth(1).locator(".three-goal").textContent()) ?? "").includes("今週の目標(TT730家): TT730 家を片付ける"));
  await week.getByRole("button", { name: "決めた" }).click();
  check("week: 決めた hides the section", (await p.locator(".three-week").count()) === 0);
  check("week: the goals stay as one line under the heading", ((await card.locator(".three-goals").textContent()) ?? "").includes("TT730 家を片付ける"));
  // 決めた後も、今年と今週の目標をテーマごとに並べて残す(#1171)
  const homeGoals = ((await card.locator(".three-goals-row", { hasText: "TT730家" }).textContent()) ?? "").replace(/\s+/g, " ");
  check("week: this year's and this week's goals stay side by side after 決めた", homeGoals.includes("今年: TT730 家を片付ける") && homeGoals.includes("今週: TT730 家を片付ける"), homeGoals);

  // 3. 並べ替え・替える・外す・足す
  await rows.nth(1).getByRole("button", { name: "2番目を上へ" }).click();
  check("edit: 上へ swaps the order", (await titles())[0] === made[1].title);
  await rows.nth(1).getByRole("button", { name: "2番目を上へ" }).click();
  await rows.nth(2).getByRole("button", { name: "替える" }).click();
  const choice = rows.nth(2).locator(".three-choice").first();
  const picked = ((await choice.locator(".three-choice-title").textContent()) ?? "").trim();
  await choice.click();
  check("edit: 替える replaces the row with the chosen candidate", (await titles())[2] === picked, picked);
  await rows.nth(2).getByRole("button", { name: "3番目を外す" }).click();
  check("edit: 外す removes the row", (await rows.count()) === 2);
  await card.locator(".three-add > summary").click();
  await card.locator(".three-add .three-choice", { hasText: made[2].title }).click();
  check("edit: 候補から足す adds a row", JSON.stringify(await titles()) === JSON.stringify(made.map((t) => t.title)));
  await p.screenshot({ path: `${SP}/tt730-morning.png` });

  // 4. 「これでいく」。日中は印を押すとタスクも完了になる。もう一度押すと戻る
  await card.getByRole("button", { name: "これでいく" }).click();
  await card.locator(".three-check").first().waitFor({ timeout: 10_000 });
  const plan = (await human("GET", `/api/three?date=${TODAY.date}`)).json.plan;
  check("decide: the three are saved in order", JSON.stringify(plan.picks.map((x) => x.taskId)) === JSON.stringify(made.map((t) => t.id)) && !!plan.decidedAt);
  await card.locator(".three-check").first().click();
  await p.waitForTimeout(1500);
  check("day: the check completes the task", (await human("GET", `/api/tasks/${made[0].id}`)).json.task.status === "done");
  check("day: the row is marked done", (await card.locator(".three-row").first().getAttribute("class"))?.includes("done"));
  await card.locator(".three-check").first().click();
  await p.waitForTimeout(1500);
  check("day: checking again brings it back", (await human("GET", `/api/tasks/${made[0].id}`)).json.task.status === "todo");
  check("day: 時間に置く opens the timeline fill with the three first", (await card.getByRole("link", { name: "時間に置く" }).getAttribute("href")) === `/timeline?fill=${made.map((t) => t.id).join(",")}`);
  // 「時間に置く」: タイムラインの「空きに詰める」が開き、3つが先に並ぶ
  await card.getByRole("link", { name: "時間に置く" }).click();
  await p.waitForURL(/\/timeline\?fill=/, { timeout: 10_000 });
  await p.locator(".fill-bar").waitFor({ timeout: 10_000 }).catch(() => {});
  await p.locator(".time-block.draft").nth(2).waitFor({ timeout: 10_000 }).catch(() => {});
  const drafts = (await p.locator(".time-block.draft .block-title").allTextContents()).map((t) => t.trim());
  check("fill: the timeline opens the fill with the three first", made.every((t, i) => (drafts[i] ?? "").includes(t.title)), JSON.stringify(drafts.slice(0, 4)));
  // ほかの画面の上の1行にも、今週の目標を出す(#1171)
  const bannerGoals = p.locator(".three-banner .three-banner-goals");
  await bannerGoals.waitFor({ timeout: 10_000 }).catch(() => {});
  check("banner: other screens show this week's goals in the one line", ((await bannerGoals.textContent().catch(() => "")) ?? "").includes("今週: TT730 家を片付ける"));
  await p.goto(`${B}/`);
  await card.locator(".three-check").first().waitFor({ timeout: 10_000 });
  await card.getByRole("button", { name: "決め直す" }).click();
  await card.getByRole("button", { name: "これでいく" }).waitFor({ timeout: 10_000 });
  check("redo: back to choosing, with the same three", JSON.stringify(await titles()) === JSON.stringify(made.map((t) => t.title)));
  await card.getByRole("button", { name: "これでいく" }).click();
  await card.locator(".three-check").first().waitFor({ timeout: 10_000 });

  // 5. AI画面の一番上にも同じカード
  await p.goto(`${B}/ai`);
  await p.locator(".today-three .three-check").first().waitFor({ timeout: 10_000 });
  check("ai: the card is on top of the AI screen", (await p.locator(".today-three .three-row").count()) === 3);

  // 6. 夜(23時): 今日をしめる。行き先・1行ずつの書き出し・気分
  await ctx.clock.setFixedTime(NIGHT.at);
  await p.goto(`${B}/`);
  const night = p.locator(".today-three.evening");
  await night.waitFor({ timeout: 10_000 });
  check("night: the heading turns into 今日をしめる", ((await night.locator(".three-heading").textContent()) ?? "") === "今日をしめる");
  check("night: the three are summed up", ((await night.locator(".three-sum").textContent()) ?? "").includes("0 / 3 済み"));
  const moveOf = (t) => night.getByRole("group", { name: `${t.title}の行き先` });
  await moveOf(made[0]).getByRole("button", { name: "明日へ" }).click();
  await moveOf(made[1]).getByRole("button", { name: /^(今週中|来週中)$/ }).click();
  await moveOf(made[2]).getByRole("button", { name: "やめる" }).click();
  check("night: the chosen move is pressed", (await moveOf(made[2]).getByRole("button", { name: "やめる" }).getAttribute("aria-pressed")) === "true");
  const dump = night.getByRole("textbox", { name: /気になる事を書き出す/ });
  await dump.fill("TT730 歯医者を予約する");
  await dump.press("Enter");
  check("night: Enter turns the line into a chip", ((await night.locator(".three-dump-chip").first().textContent()) ?? "").includes("TT730 歯医者を予約する") && (await dump.inputValue()) === "");
  await night.getByRole("button", { name: "気分 良い" }).click();
  check("night: the mood is pressed", (await night.getByRole("button", { name: "気分 良い" }).getAttribute("aria-pressed")) === "true");
  await night.getByRole("button", { name: "今日をしめる" }).click();
  await night.locator(".three-closed").waitFor({ timeout: 10_000 }).catch(() => {});
  check("night: the day is closed", ((await night.locator(".three-closed").textContent()) ?? "") === "しめました");
  const t0 = (await human("GET", `/api/tasks/${made[0].id}`)).json.task;
  const t2 = (await human("GET", `/api/tasks/${made[2].id}`)).json.task;
  check("night: 明日へ moves the day to tomorrow", t0.scheduledDate === NEXT.date, t0.scheduledDate);
  check("night: やめる puts it back to Backlog without a date", t2.status === "backlog" && t2.scheduledDate === null, JSON.stringify([t2.status, t2.scheduledDate]));
  await p.screenshot({ path: `${SP}/tt730-night.png` });

  // 7. 0時を過ぎても、4時までは前の日をしめる
  await ctx.clock.setFixedTime(jst(1, 1, 30).at);
  await p.goto(`${B}/`);
  await p.locator(".today-three.evening .three-closed").waitFor({ timeout: 10_000 }).catch(() => {});
  check("after midnight: still the same day's close", ((await p.locator(".today-three.evening .three-closed").textContent()) ?? "") === "しめました");

  // 8. 次の朝: 昨日の結果を1行で出し、夜に書き出した物が候補に入る
  await ctx.clock.setFixedTime(NEXT.at);
  await p.goto(`${B}/`);
  const next = p.locator(".today-three");
  await next.locator(".three-yesterday").waitFor({ timeout: 10_000 });
  check("next morning: yesterday's result in one line", ((await next.locator(".three-yesterday").textContent()) ?? "") === "昨日: 3つのうち 0 / 3 済み・しめた");
  const overview = (await human("GET", `/api/three?date=${NEXT.date}`)).json;
  const all = [...overview.suggestion.picks, ...overview.suggestion.more];
  check("next morning: the written line is a candidate", all.some((x) => x.title === "TT730 歯医者を予約する" && x.reason === "夜に書き出した"));
  check("next morning: yesterday's leftover is suggested", all.some((x) => x.taskId === made[0].id));

  // 9. スマホの幅: カードが横にはみ出さない
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true });
  await phone.clock.setFixedTime(NEXT.at);
  await phone.addCookies(await ctx.cookies());
  const q = await phone.newPage();
  q.on("pageerror", (e) => errors.push(String(e)));
  await q.goto(`${B}/`);
  await q.locator(".today-three").waitFor({ timeout: 10_000 });
  const overflow = await q.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check("phone: no sideways scroll", overflow <= 0, String(overflow));
  await q.screenshot({ path: `${SP}/tt730-phone.png` });
  // AI画面では、スマホで1行にたたむ(頼む欄を下へ押し出さない)。押すと開く
  await q.goto(`${B}/ai`);
  await q.locator(".today-three").waitFor({ timeout: 10_000 });
  check("phone ai: the card is folded to one line", (await q.locator(".today-three.folded").count()) === 1 && (await q.locator(".today-three .three-row").count()) === 0);
  await q.locator(".three-fold").click();
  check("phone ai: tapping opens the card", (await q.locator(".today-three .three-row").count()) > 0 && (await q.locator(".three-fold").getAttribute("aria-expanded")) === "true");
  await phone.close();
} finally {
  for (const t of made) await human("PATCH", `/api/tasks/${t.id}`, { status: "archived" });
  await human("PUT", "/api/three/goals", { kind: "year", period: year, category: "tt-home", text: "" });
  await human("PUT", "/api/frames", original);
}

check("no page errors", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
