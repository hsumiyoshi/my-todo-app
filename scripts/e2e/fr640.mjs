import { chromium } from "playwright-core";
// #640: テーマの枠。テーマごとに週の枠を決め、その時間に、ホームの「いまの枠」へ、そのテーマのタスクをやる順で出す。
// 時刻で変わる画面なので、ブラウザの時計を止めて確かめる(2030年1月8日 火曜 21:40。ほかのテストのタスクの日付と重ならない先の日)
// scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const BIZ = "claude-code:haruki";
const api = (method, path, data, actor) =>
  fetch(`${B}${path}`, {
    method,
    headers: { Authorization: `Bearer ${TOKEN}`, ...(actor ? { "X-Actor-Id": actor } : {}), "Content-Type": "application/json" },
    body: data ? JSON.stringify(data) : undefined,
  });
const mk = async (title, extra = {}) =>
  (await (await api("POST", "/api/tasks", { title, status: "todo", project: "f640", assigneeType: "human", ...extra }, BIZ)).json()).task;
const deps = (t, on) => api("PUT", `/api/tasks/${t.id}/deps`, { dependsOn: on.map((x) => x.id) }, BIZ);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const NOW = new Date(2030, 0, 8, 21, 40, 0);
const DAY = NOW.getDay(); // 火曜 = 2
const DAY_LABELS = ["日", "月", "火", "水", "木", "金", "土"];

// --- 作り物のタスク ---
// ロボット(計画名【枠640】で決める)
const R1 = await mk("【枠640】見積りを返す", { dueDate: "2030-01-07" });
const R2 = await mk("【枠640】資料を直す", { scheduledDate: "2030-01-08" });
const R3 = await mk("【枠640】候補を決める");
const R4 = await mk("【枠640】先例を調べる", { assigneeType: "ai", assigneeId: BIZ });
const R5 = await mk("【枠640】現場に連絡する");
await deps(R4, [R3]);
await deps(R5, [R3]);
const R6 = await mk("【枠640】調べを読む", { dueDate: "2030-01-12" });
const R7 = await mk("【枠640】記録を見直す");
const R8 = await mk("【枠640】計画を書く");
const RB = await mk("【枠640】古い資料を片付ける", { status: "backlog" });
// トレード(タグで決める)
const T1 = await mk("記録を付ける640", { tags: ["枠640株"], scheduledDate: "2030-01-08" });
const T2 = await mk("振り返りを書く640", { tags: ["枠640株"] });
// 家のこと(プロジェクトで決める)
const H1 = await mk("書類を出す640", { project: "f640home", priority: 1 });
// 時刻の決まった予定(相手の居る物)。22:30〜23:00
const APPT = await mk("取引先と電話640", { project: "f640home", timeBlockStart: "2030-01-08T22:30:00", timeBlockEnd: "2030-01-08T23:00:00" });
const all = [R1, R2, R3, R4, R5, R6, R7, R8, RB, T1, T2, H1, APPT];
check("the seed is filed", all.every((t) => t?.id), JSON.stringify(all.map((t) => t?.seq)));

// --- PC ---
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await ctx.clock.setFixedTime(NOW);
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));
const settle = (page = p, ms = 500) => page.waitForTimeout(ms);
const human = (page, method, path, data) =>
  page.evaluate(async ([method, path, data]) => {
    const r = await fetch(path, { method, headers: data ? { "content-type": "application/json" } : {}, body: data ? JSON.stringify(data) : undefined });
    return { status: r.status, body: await r.json().catch(() => null) };
  }, [method, path, data]);
const text = async (loc) => ((await loc.textContent()) ?? "").replace(/\s+/g, " ").trim();
const cardOf = (page = p) => page.locator(".frame-card");
const home = async (page = p) => {
  await page.goto(`${B}/`);
  await cardOf(page).waitFor();
  await settle(page);
};
const rowTitles = async (page = p) => (await cardOf(page).locator(".deps-turn-title").allTextContents()).map((s) => s.replace(/^#\d+\s*/, "").trim());
const title = (page = p) => page.locator(".task-modal .title-input").inputValue();
const navAt = (page = p) => page.locator(".modal-nav-at").textContent();
const closeModal = async (page = p) => {
  await page.locator(".modal-close").click();
  await page.locator(".task-modal").waitFor({ state: "detached" });
};
const pickOptions = async (page = p) => (await cardOf(page).locator(".frame-pick option").allTextContents()).map((s) => s.trim());

// --- 初めの形: 枠は無い。テーマは4つ。枠を決めていない間は、ホームにカードを出さない(#751 の C) ---
await p.goto(`${B}/`);
await p.locator(".today-group, .horizon-group").first().waitFor();
await settle(p, 1500);
check("pc: the clock is held at the test time", (await p.evaluate(() => new Date().getHours() * 60 + new Date().getMinutes())) === 21 * 60 + 40);
check("pc: with no frames, the home shows no frame card", (await cardOf().count()) === 0);
const byAi = await api("PUT", "/api/frames", { categories: [{ id: "x", name: "AIのテーマ" }], restId: null, rules: [], slots: [] }, BIZ);
check("an AI key cannot change the frames", byAi.status === 403, String(byAi.status));

// --- 設定の画面(テーマの設定。#751 の A でテーマのページの上から開く) ---
await p.goto(`${B}/themes`);
await p.locator(".theme-settings-link").click();
await p.waitForURL(/\/frames$/);
check("pc: the settings page is called テーマの設定", (await text(p.locator("h1.view-title"))) === "テーマの設定", await text(p.locator("h1.view-title")));
await p.locator(".frames-section").first().waitFor();
await settle();
const catNames = async () => p.locator(".frames-cat-name").evaluateAll((els) => els.map((el) => el.value));
const catCount = async (id) => text(p.locator(`.frames-cat[data-cat="${id}"] .frames-cat-count`));
const state = async () => text(p.locator(".frames-state"));
const saveBtn = p.locator(".frames-save .btn.primary");
check("pc: the settings open from the card with the four categories", same(await catNames(), ["トレード", "ロボット", "家のこと", "その他"]), JSON.stringify(await catNames()));
check("pc: the last category takes what no rule matches", await p.locator('.frames-cat[data-cat="other"] input[type="radio"]').isChecked());
check("pc: nothing to save at first", (await saveBtn.isDisabled()) && (await state()) === "保存してあります", await state());
const ruleRow = (kind, value) => p.locator(`.frames-rule-group[data-kind="${kind}"] .frames-rule`, { has: p.locator(".frames-rule-value", { hasText: new RegExp(`^${value}$`) }) });
check("pc: the plan name on open tasks is offered with its count", (await text(ruleRow("plan", "枠640").locator(".frames-rule-count"))) === "9件", await text(ruleRow("plan", "枠640").locator(".frames-rule-count")));
check("pc: tags and projects on open tasks are offered too", (await ruleRow("tag", "枠640株").count()) === 1 && (await text(ruleRow("project", "f640home").locator(".frames-rule-count"))) === "2件");
const before = Number((await catCount("other")).replace("件", ""));
// ルールを割り当てると、保存する前に件数が数え直される
await ruleRow("plan", "枠640").locator("select").selectOption({ label: "ロボット" });
await ruleRow("tag", "枠640株").locator("select").selectOption({ label: "トレード" });
await ruleRow("project", "f640home").locator("select").selectOption({ label: "家のこと" });
check("pc: assigning rules recounts the categories at once", (await catCount("robot")) === "6件" && (await catCount("trade")) === "2件" && (await catCount("home")) === "2件", JSON.stringify([await catCount("robot"), await catCount("trade"), await catCount("home")]));
check("pc: what moved out leaves the catch-all category", Number((await catCount("other")).replace("件", "")) === before - 10, `${before} -> ${await catCount("other")}`);
check("pc: the page says it is not saved yet", (await state()) === "まだ保存していません" && !(await saveBtn.isDisabled()), await state());
// 並びを替える・元に戻す
await p.getByLabel("トレードを下へ").click();
check("pc: a category moves down", same(await catNames(), ["ロボット", "トレード", "家のこと", "その他"]), JSON.stringify(await catNames()));
await p.getByLabel("トレードを上へ").click();
check("pc: and back up", same(await catNames(), ["トレード", "ロボット", "家のこと", "その他"]));
// テーマを足す・消す
await p.getByRole("button", { name: "テーマを足す" }).click();
check("pc: a category can be added", (await catNames()).length === 5 && (await catNames())[4] === "テーマ5", JSON.stringify(await catNames()));
// 消すテーマに枠があれば、その枠も一緒に消える(持ち主の無い枠を、画面に残さない)
await p.getByRole("button", { name: "枠を足す" }).click();
await p.getByLabel("枠1のテーマ").selectOption({ label: "テーマ5" });
check("pc: a frame can belong to the new category", (await p.locator(".frames-slot").count()) === 1);
await p.getByLabel("テーマ5を消す").click();
check("pc: and removed, together with its frame", (await catNames()).length === 4 && (await p.locator(".frames-slot").count()) === 0, `${(await catNames()).length} / ${await p.locator(".frames-slot").count()}`);
// 枠を足す。曜日を入れずに保存すると、どこが違うかを言って断る
await p.getByRole("button", { name: "枠を足す" }).click();
await p.getByLabel("枠1のテーマ").selectOption({ label: "ロボット" });
await saveBtn.click();
await settle();
check("pc: a frame without a weekday is refused with the reason", (await state()) === "「ロボット」の枠に、曜日が入っていません" && (await p.locator(".frames-state.error").count()) === 1, await state());
const stillDefault = await human(p, "GET", "/api/frames");
check("pc: a refused save changes nothing", stillDefault.body.settings.slots.length === 0 && stillDefault.body.settings.rules.every((r) => r.value !== "枠640"), JSON.stringify(stillDefault.body.settings.slots));
await p.locator('[aria-label="枠1の曜日"] .frames-day', { hasText: DAY_LABELS[DAY] }).click();
check("pc: the weekday chip turns on", (await p.locator('[aria-label="枠1の曜日"] .frames-day.on').allTextContents()).join("") === DAY_LABELS[DAY]);
check("pc: a new frame starts at 21:00 to 23:00", (await p.getByLabel("枠1の始まり").inputValue()) === "21:00" && (await p.getByLabel("枠1の終わり").inputValue()) === "23:00");
// トレードは明日の 21:00〜22:30、家のことは土曜の朝
await p.getByRole("button", { name: "枠を足す" }).click();
await p.getByLabel("枠2のテーマ").selectOption({ label: "トレード" });
await p.locator('[aria-label="枠2の曜日"] .frames-day', { hasText: DAY_LABELS[(DAY + 1) % 7] }).click();
await p.getByLabel("枠2の終わり").fill("22:30");
await p.getByRole("button", { name: "枠を足す" }).click();
await p.getByLabel("枠3のテーマ").selectOption({ label: "家のこと" });
await p.locator('[aria-label="枠3の曜日"] .frames-day', { hasText: "土" }).click();
await p.getByLabel("枠3の始まり").fill("09:00");
await p.getByLabel("枠3の終わり").fill("11:00");
await saveBtn.click();
await p.locator(".frames-state:not(.error)", { hasText: "保存してあります" }).waitFor({ timeout: 10_000 }).catch(() => {});
check("pc: a valid setting is saved", (await state()) === "保存してあります" && (await saveBtn.isDisabled()), await state());
check("pc: saving is announced", (await p.locator(".app-toast", { hasText: "テーマの設定を保存しました" }).count()) >= 1);
await p.screenshot({ path: `${SP}/fr640-settings.png`, fullPage: true });
await p.reload();
await p.locator(".frames-slot").first().waitFor();
await settle();
check("pc: the saved frames come back after a reload", (await p.locator(".frames-slot").count()) === 3 && (await p.getByLabel("枠2の終わり").inputValue()) === "22:30" && (await p.locator('[aria-label="枠3の曜日"] .frames-day.on').allTextContents()).join("") === "土");
check("pc: the saved rules come back after a reload", (await ruleRow("plan", "枠640").locator("select").evaluate((el) => el.selectedOptions[0].textContent)) === "ロボット" && (await catCount("robot")) === "6件");
// 書きかけを「元に戻す」
await p.getByLabel("枠3(土 09:00〜11:00)を消す").click();
check("pc: removing a frame is a draft until saved", (await p.locator(".frames-slot").count()) === 2 && (await state()) === "まだ保存していません");
await p.getByRole("button", { name: "元に戻す" }).click();
check("pc: the draft can be thrown away", (await p.locator(".frames-slot").count()) === 3 && (await state()) === "保存してあります");

// --- ホーム: 枠の中(火曜 21:40。ロボットの枠 21:00〜23:00) ---
await home();
await cardOf().locator(".frame-rows").waitFor();
check("pc: inside a frame the card names the category", (await text(cardOf().locator(".frame-title"))) === "いまは ロボット の枠", await text(cardOf().locator(".frame-title")));
check("pc: once frames exist the card links to テーマの設定", (await text(cardOf().locator(".frame-settings"))) === "テーマの設定" && (await cardOf().locator(".frame-settings").getAttribute("href")) === "/frames");
check("pc: it shows the frame's time, what is left, and the queue size", (await text(cardOf().locator(".frame-sub"))) === "21:00〜23:00 ・ 残り 1時間20分 ・ 列に 6件", await text(cardOf().locator(".frame-sub")));
check("pc: an appointment inside the frame is shown first", same((await cardOf().locator(".frame-fixed-item").allTextContents()).map((s) => s.replace(/\s+/g, " ").trim()), ["22:30予定: 取引先と電話640"]) || same(await Promise.all([text(cardOf().locator(".frame-fixed-time")), text(cardOf().locator(".frame-fixed-title"))]), ["22:30", "予定: 取引先と電話640"]), JSON.stringify(await cardOf().locator(".frame-fixed-item").allTextContents()));
check("pc: the queue lists the first five in do-first order", same(await rowTitles(), [R1, R2, R3, R6, R7].map((t) => t.title)), JSON.stringify(await rowTitles()));
check("pc: the rows are numbered", same((await cardOf().locator(".deps-turn-no").allTextContents()).map((s) => s.trim()), ["1", "2", "3", "4", "5"]));
const whys = async (t) => (await cardOf().locator(".deps-turn-row", { hasText: t.title }).locator(".deps-why").allTextContents()).map((s) => s.trim());
check("pc: the rows carry their reasons", same(await whys(R1), ["締切 1/7 超過"]) && same(await whys(R2), ["予定 1/8 今日"]) && same(await whys(R3), ["2件が待つ"]) && same(await whys(R6), ["締切 1/12"]), JSON.stringify([await whys(R1), await whys(R2), await whys(R3), await whys(R6)]));
check("pc: backlog, blocked and AI tasks stay out of the queue", (await cardOf().locator(".deps-turn-row", { hasText: RB.title }).count()) === 0 && (await cardOf().locator(".deps-turn-row", { hasText: R5.title }).count()) === 0 && (await cardOf().locator(".deps-turn-row", { hasText: R4.title }).count()) === 0);
await p.screenshot({ path: `${SP}/fr640-home.png` });
await cardOf().locator(".frame-more").click();
check("pc: the rest of the queue unfolds", same(await rowTitles(), [R1, R2, R3, R6, R7, R8].map((t) => t.title)) && (await text(cardOf().locator(".frame-more"))) === "先頭の 5件だけにする", JSON.stringify(await rowTitles()));
await cardOf().locator(".frame-more").click();
check("pc: and folds again", (await rowTitles()).length === 5 && (await text(cardOf().locator(".frame-more"))) === "残り 1件を出す");
// 1件目から始める → 次へ
await cardOf().locator(".frame-go").click();
await p.locator(".task-modal").waitFor();
await settle();
check("pc: start opens the first task of the queue", (await title()) === R1.title && (await navAt()) === "1 / 6", `${await title()} ${await navAt()}`);
await p.getByLabel("次のタスクへ").click();
await settle();
check("pc: next follows the queue", (await title()) === R2.title && (await navAt()) === "2 / 6", `${await title()} ${await navAt()}`);
await closeModal();
await cardOf().locator(".deps-turn-row", { hasText: R3.title }).locator(".deps-turn").click();
await p.locator(".task-modal").waitFor();
await settle();
check("pc: a row opens at its place in the queue", (await title()) === R3.title && (await navAt()) === "3 / 6", `${await title()} ${await navAt()}`);
await closeModal();
await cardOf().locator(".frame-fixed-item").click();
await p.locator(".task-modal").waitFor();
await settle();
check("pc: the appointment opens its task", (await title()) === APPT.title, await title());
await closeModal();

// --- 手で始める(ほかのテーマ) ---
const opts = await pickOptions();
check("pc: the picker offers the other categories with queue sizes", opts[0] === "ほかのテーマ…" && opts.includes("トレード(2件)") && opts.includes("家のこと(1件)") && !opts.some((o) => o.startsWith("ロボット")), JSON.stringify(opts));
await cardOf().locator(".frame-pick select").selectOption({ label: "家のこと(1件)" });
await settle();
check("pc: a picked category is started by hand", (await text(cardOf().locator(".frame-title"))) === "家のこと を始めています" && (await text(cardOf().locator(".frame-sub"))) === "手で始めた ・ 列に 1件", `${await text(cardOf().locator(".frame-title"))} / ${await text(cardOf().locator(".frame-sub"))}`);
check("pc: its queue holds its task, with the priority shown", same(await rowTitles(), [H1.title]) && same(await whys(H1), ["P1"]), JSON.stringify([await rowTitles(), await whys(H1)]));
check("pc: the appointment still waits for its time, outside the queue", (await text(cardOf().locator(".frame-fixed-title"))) === "予定: 取引先と電話640");
await p.reload();
await cardOf().waitFor();
await settle();
check("pc: the hand-started category survives a reload", (await text(cardOf().locator(".frame-title"))) === "家のこと を始めています", await text(cardOf().locator(".frame-title")));
await cardOf().locator(".frame-stop").click();
await settle(p, 300);
check("pc: stopping returns to the running frame", (await text(cardOf().locator(".frame-title"))) === "いまは ロボット の枠", await text(cardOf().locator(".frame-title")));

// --- 時刻が進む: 枠が終わると、開いたままでも次の枠に替わる(23:05) ---
await ctx.clock.setFixedTime(new Date(2030, 0, 8, 23, 5, 0));
await cardOf().locator(".frame-title", { hasText: "次の枠" }).waitFor({ timeout: 45_000 }).catch(() => {});
check("pc: when the frame ends, the open card moves on to the next frame", (await text(cardOf().locator(".frame-title"))) === "次の枠: トレード ・ 明日 21:00", await text(cardOf().locator(".frame-title")));
check("pc: it says how long until then and how many wait", (await text(cardOf().locator(".frame-sub"))) === "あと 21時間55分 ・ 列に 2件", await text(cardOf().locator(".frame-sub")));
check("pc: outside a frame there is no queue, only the picker", (await cardOf().locator(".frame-rows").count()) === 0 && (await pickOptions())[0] === "いま始める…");
// 予定の時刻(23:00)を過ぎても済んでいない物は、列に戻る
check("pc: an appointment whose time has passed joins its category's queue", (await pickOptions()).includes("家のこと(2件)"), JSON.stringify(await pickOptions()));
await cardOf().locator(".frame-pick select").selectOption({ label: "トレード(2件)" });
await settle();
check("pc: starting by hand works outside a frame too", (await text(cardOf().locator(".frame-title"))) === "トレード を始めています" && same(await rowTitles(), [T1.title, T2.title]), JSON.stringify(await rowTitles()));
await cardOf().locator(".frame-stop").click();
await ctx.clock.setFixedTime(NOW);
check("pc: no page errors", errors.length === 0, JSON.stringify(errors));

// --- 段2: タイムラインに、枠を帯で出す(1分 = 0.8px) ---
// タイムラインは、サーバーが今日の日付を入れて描く。ブラウザの時計を2030年に止めているので、日付の文字が食い違い、
// React が「サーバーの描いた文字と違う」(#418)を出す。時計を止めたテストだけの事なので、この先はそのエラーを除いて数える
const realErrors = (list) => list.filter((e) => !/Minified React error #418/.test(e));
const PX = 0.8;
const bandInfo = async (loc) => ({ name: await text(loc.locator(".frame-band-name")), label: await loc.getAttribute("aria-label") });
await p.goto(`${B}/timeline`);
await p.locator(".timeline-body").waitFor();
const dayBands = p.locator(".timeline-body .frame-band");
await dayBands.first().waitFor({ timeout: 10_000 }).catch(() => {});
check("pc: the day view lays today's frame as a band", (await dayBands.count()) === 1 && same(await bandInfo(dayBands.first()), { name: "ロボット", label: "ロボットの枠 21:00〜23:00" }), JSON.stringify(await dayBands.count()));
// 帯と欄の場所は、同じ瞬間に測る(開いた直後は、今の時刻まで欄が動く。別々に測ると、その間にずれる)
const geo = (page, bandSel, hostSel) =>
  page.evaluate(([bandSel, hostSel]) => {
    const band = document.querySelector(bandSel).getBoundingClientRect();
    const host = document.querySelector(hostSel).getBoundingClientRect();
    return { top: band.top - host.top, height: band.height, left: band.left - host.left, right: host.right - band.right, width: band.width, hostWidth: host.width };
  }, [bandSel, hostSel]);
const dayGeo = await geo(p, ".timeline-body .frame-band", ".timeline-body");
check("pc: the band sits at the frame's time", Math.abs(dayGeo.top - 21 * 60 * PX) <= 1 && Math.abs(dayGeo.height - 120 * PX) <= 1, JSON.stringify(dayGeo));
check("pc: the band keeps clear of the hour labels", dayGeo.left >= 40 && dayGeo.right >= 0, JSON.stringify(dayGeo));
check("pc: the band does not take clicks", (await dayBands.first().evaluate((el) => getComputedStyle(el).pointerEvents)) === "none");
// 帯と予定は、別々に読み込む。帯だけが先に出た瞬間に見ると、予定がまだ無い
await p.locator(".timeline-body .time-block").first().waitFor({ timeout: 10_000 }).catch(() => {});
check("pc: appointments are drawn over the band", await p.evaluate(() => {
  const band = document.querySelector(".timeline-body .frame-band");
  const block = document.querySelector(".timeline-body .time-block");
  // 帯は予定より先に描き、重なりの指定を持たない(後から描く予定が、上に来る)
  return !!band && !!block && !!(band.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING) && getComputedStyle(band).zIndex === "auto";
}));
// 次の日(水曜)はトレードの枠。その次の日(木曜)は、枠が無い
await p.getByRole("button", { name: "次の日" }).click();
await p.locator(".timeline-body .frame-band .frame-band-name", { hasText: "トレード" }).waitFor({ timeout: 10_000 }).catch(() => {});
const wedGeo = await geo(p, ".timeline-body .frame-band", ".timeline-body");
check("pc: the next day shows that day's frame", (await p.locator(".timeline-body .frame-band").count()) === 1 && same(await bandInfo(p.locator(".timeline-body .frame-band").first()), { name: "トレード", label: "トレードの枠 21:00〜22:30" }) && Math.abs(wedGeo.top - 21 * 60 * PX) <= 1 && Math.abs(wedGeo.height - 90 * PX) <= 1, JSON.stringify(wedGeo));
await p.getByRole("button", { name: "次の日" }).click();
await settle();
check("pc: a day without frames has no band", (await p.locator(".timeline-body .frame-band").count()) === 0 && (await p.locator(".timeline-body .hour-line").count()) > 0);
// 週: 曜日ごとの枠が、その日の列にだけ出る
await p.goto(`${B}/timeline?mode=week`);
await p.locator(".cal-week-body").waitFor();
await p.locator(".cal-day-col .frame-band").first().waitFor({ timeout: 10_000 }).catch(() => {});
const colBands = (day) => p.locator(`.cal-day-col[data-day="${day}"] .frame-band`);
const weekNames = {};
for (const d of ["2030-01-06", "2030-01-07", "2030-01-08", "2030-01-09", "2030-01-10", "2030-01-11", "2030-01-12"]) weekNames[d] = (await colBands(d).locator(".frame-band-name").allTextContents()).map((s) => s.trim());
check("pc: the week view lays each frame in its weekday's column", same(weekNames, { "2030-01-06": [], "2030-01-07": [], "2030-01-08": ["ロボット"], "2030-01-09": ["トレード"], "2030-01-10": [], "2030-01-11": [], "2030-01-12": ["家のこと"] }), JSON.stringify(weekNames));
const satGeo = await geo(p, '.cal-day-col[data-day="2030-01-12"] .frame-band', '.cal-day-col[data-day="2030-01-12"]');
check("pc: a week band sits at its time and fills the column", Math.abs(satGeo.top - 9 * 60 * PX) <= 1 && Math.abs(satGeo.height - 120 * PX) <= 1 && satGeo.width >= satGeo.hostWidth - 3, JSON.stringify(satGeo));
check("pc: the categories keep their colours", (await colBands("2030-01-08").first().getAttribute("class")).includes("frame-c1") && (await colBands("2030-01-09").first().getAttribute("class")).includes("frame-c0") && (await colBands("2030-01-12").first().getAttribute("class")).includes("frame-c2"));
// 月の画面には、帯を出さない(時刻の軸が無い)
await p.goto(`${B}/timeline?mode=month`);
await p.locator(".cal-month-grid").waitFor();
check("pc: the month view has no bands", (await p.locator(".frame-band").count()) === 0);
check("pc: the timeline raises no errors of its own", realErrors(errors).length === 0, JSON.stringify(realErrors(errors)));

// --- スマホ ---
const mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await mctx.clock.setFixedTime(NOW);
await mctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const m = await mctx.newPage();
const merrors = [];
m.on("pageerror", (e) => merrors.push(String(e)));
await home(m);
await cardOf(m).locator(".frame-rows").waitFor();
const scrollW = () => m.evaluate(() => document.documentElement.scrollWidth);
check("phone: the card shows the running frame", (await text(cardOf(m).locator(".frame-title"))) === "いまは ロボット の枠" && (await rowTitles(m)).length === 5);
check("phone: the home page is not widened", (await scrollW()) <= 390, String(await scrollW()));
const go = await cardOf(m).locator(".frame-go").boundingBox();
const rowBox = await cardOf(m).locator(".deps-turn").first().boundingBox();
check("phone: the start button and the rows are at least 44px tall", go.height >= 44 && rowBox.height >= 44, JSON.stringify({ go, rowBox }));
await cardOf(m).locator(".deps-turn").first().tap();
await m.locator(".task-modal").waitFor();
await settle(m);
check("phone: a row opens its task in the queue", (await title(m)) === R1.title && (await navAt(m)) === "1 / 6", `${await title(m)} ${await navAt(m)}`);
await closeModal(m);
await m.goto(`${B}/frames`);
await m.locator(".frames-slot").first().waitFor();
await settle(m);
check("phone: the settings page is not widened", (await scrollW()) <= 390, String(await scrollW()));
const dayBox = await m.locator(".frames-day").first().boundingBox();
const saveBox = await m.locator(".frames-save .btn.primary").boundingBox();
check("phone: the weekday chips and the save button are easy to tap", dayBox.width >= 40 && dayBox.height >= 40 && saveBox.height >= 44, JSON.stringify({ dayBox, saveBox }));
await m.screenshot({ path: `${SP}/fr640-phone-settings.png`, fullPage: true });
check("phone: no page errors", merrors.length === 0, JSON.stringify(merrors));
// 段2: スマホのタイムラインにも帯が出て、画面を広げない
await m.goto(`${B}/timeline`);
await m.locator(".timeline-body .frame-band").first().waitFor({ timeout: 10_000 }).catch(() => {});
const mBand = await m.locator(".timeline-body .frame-band").first().boundingBox();
check("phone: the day view shows the band inside the screen", (await m.locator(".timeline-body .frame-band").count()) === 1 && mBand.x >= 0 && mBand.x + mBand.width <= 390 && (await scrollW()) <= 390, JSON.stringify(mBand));
await m.goto(`${B}/timeline?mode=week`);
await m.locator(".cal-day-col .frame-band").first().waitFor({ timeout: 10_000 }).catch(() => {});
check("phone: the week view shows the bands without widening the page", (await m.locator(".cal-day-col .frame-band").count()) === 3 && (await scrollW()) <= 390, String(await scrollW()));
check("phone: the timeline raises no errors of its own", realErrors(merrors).length === 0, JSON.stringify(realErrors(merrors)));

// 後のテストのホームに枠を残さない(初めの形に戻す)
const reset = await human(p, "PUT", "/api/frames", {
  categories: [{ id: "trade", name: "トレード" }, { id: "robot", name: "ロボット" }, { id: "home", name: "家のこと" }, { id: "other", name: "その他" }],
  restId: "other",
  rules: [{ kind: "plan", value: "トレード", categoryId: "trade" }, { kind: "plan", value: "ロボット", categoryId: "robot" }],
  slots: [],
});
check("the frames are put back for the tests that follow", reset.status === 200 && reset.body.settings.slots.length === 0, JSON.stringify(reset.status));

await browser.close();
console.log(fail === 0 ? "ALL PASS" : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
