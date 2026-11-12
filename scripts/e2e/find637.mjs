import { chromium } from "playwright-core";
// #637: 依存図でタスクを探しやすくし、どれから手を付けるかを見せる(やる順の一覧・カードの番号・探す・図の中の場所へ動く)
// #638: 矢印の無い、同じ計画のタスクを1つの枠にまとめる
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
  (await (await api("POST", "/api/tasks", { title, status: "todo", project: "u637", assigneeType: "human", ...extra }, BIZ)).json()).task;
const deps = (t, on) => api("PUT", `/api/tasks/${t.id}/deps`, { dependsOn: on.map((x) => x.id) }, BIZ);
const ai = { assigneeType: "ai", assigneeId: BIZ };

// --- PC ---
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));
const settle = (page = p, ms = 600) => page.waitForTimeout(ms);
const human = (page, method, path, data) =>
  page.evaluate(async ([method, path, data]) => {
    const r = await fetch(path, { method, headers: data ? { "content-type": "application/json" } : {}, body: data ? JSON.stringify(data) : undefined });
    return { status: r.status, body: await r.json().catch(() => null) };
  }, [method, path, data]);
await p.goto(`${B}/deps`);
// 画面が「今日」と見る日(ブラウザの時計)から、日付を作る
const today = await p.evaluate(() => {
  const d = new Date();
  const z = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
});
const day = (n) => {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const md = (s) => `${Number(s.slice(5, 7))}/${Number(s.slice(8, 10))}`;

// --- 作り物のタスク(作った順に番号が付く) ---
// 連なり1: A → B(AI) → C。A は2件を待たせている
const A = await mk("【渡り】1 行き先を決める");
const Bt = await mk("【渡り】2 経路を調べる", ai);
const C = await mk("【渡り】3 まとめる");
await deps(Bt, [A]);
await deps(C, [Bt]);
// 連なり2: D → E。D は1件を待たせている
const D = await mk("棚を選ぶ");
const E = await mk("棚を組む");
await deps(E, [D]);
// 矢印の無い計画(題名の【名前】)
const R = await mk("【練習】右手の音階", { scheduledDate: day(1) });
const L = await mk("【練習】左手の音階", { status: "backlog" });
const T = await mk("【練習】録音を聞く", ai);
const G = await mk("【練習】楽譜を買う");
// 矢印の無い計画(親子)
const PARENT = await mk("旅の準備");
const H = await mk("宿を取る", { parentId: PARENT.id, dueDate: day(-1) });
const K = await mk("切符を買う", { parentId: PARENT.id });
// 単発
const X = await mk("歯医者に行く", { priority: 0 });
const Y = await mk("下書きを見直す");
// 同じ【名前】で、別のプロジェクトの段
const Z = await mk("【練習】よその段", { project: "v637" });
// 連なり【渡り】と同じ【名前】の、矢印の無い段(AIの担当)。連なりの領域に入る。V は別のプロジェクト
const W = await mk("【渡り】荷物を量る", ai);
const V = await mk("【渡り】よその荷物", { project: "v637", ...ai });
// 同じ計画【組立】の、矢印でつながっていない連なりが2本(#649)。ほかの確かめに混ざらないよう、別のプロジェクトに置く
const w649 = { project: "w649" };
const N1 = await mk("【組立】1 部品を買う", w649);
const N2 = await mk("【組立】2 脚を付ける", w649);
await deps(N2, [N1]);
const M1 = await mk("【組立】説明書を読む", w649);
const M2 = await mk("【組立】動かしてみる", w649);
await deps(M2, [M1]);
const M3 = await mk("【組立】道具を借りる", w649);
// 2本の連なりの形を変えておく(段の数が同じだと、矢印を取り違えても見分けが付かない)
const M4 = await mk("【組立】片付ける", w649);
await deps(M4, [M2]);
const all = [A, Bt, C, D, E, R, L, T, G, PARENT, H, K, X, Y, Z, W, V, N1, N2, M1, M2, M3, M4];
check("the seed is filed", all.every((t) => t?.id), JSON.stringify(all.map((t) => t?.seq)));
const gDone = await human(p, "PATCH", `/api/tasks/${G.id}`, { status: "done" });
check("the human finishes one step of the plan", gDone.status === 200, JSON.stringify(gDone.status));

const openDeps = async (page = p, project = "u637") => {
  await page.goto(`${B}/deps`);
  await page.locator(".deps-toolbar").waitFor();
  await page.locator(".deps-toolbar select").selectOption(project);
  await page.locator(".dep-node").first().waitFor();
  await settle(page);
};
const card = (page, t) => page.locator(".dep-node", { hasText: t.title.replace(/^【[^】]*】/, "") });
const row = (page, t) => page.locator(".deps-turn-row", { hasText: t.title });
const rowTitles = async (page = p) => (await page.locator(".deps-turn-row .deps-turn-title").allTextContents()).map((s) => s.replace(/^#\d+\s*/, "").trim());
const rowNos = async (page = p) => (await page.locator(".deps-turn-row .deps-turn-no").allTextContents()).map((s) => s.trim());
const title = (page = p) => page.locator(".task-modal .title-input").inputValue();
const navAt = (page = p) => page.locator(".modal-nav-at").textContent();
const closeModal = async (page = p) => {
  await page.locator(".modal-close").click();
  await page.locator(".task-modal").waitFor({ state: "detached" });
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

await openDeps();

// --- #638: 計画の枠 ---
const groups = p.locator(".deps-group");
check("pc: plans without arrows are framed without the singles toggle", (await groups.count()) === 2, String(await groups.count()));
const practice = p.locator('.deps-group[data-plan="label:練習"]');
const trip = p.locator(`.deps-group[data-plan="parent:${PARENT.id}"]`);
check("pc: the label frame is named after the plan", ((await practice.locator(".deps-group-name").textContent()) ?? "").trim() === "【練習】", await practice.locator(".deps-group-name").textContent());
// 「済み」は計画の全体で数える(別のプロジェクトの段も入る)。「矢印なし」は、今この枠に出している段の数
check("pc: the label frame counts shown steps, and finished steps of the whole plan", ((await practice.locator(".deps-group-count").textContent()) ?? "").replace(/\s+/g, " ").trim() === "矢印なし 3件 · 済み 1/5", await practice.locator(".deps-group-count").textContent());
check(
  "pc: the label frame holds its open steps in filing order, backlog included",
  same((await practice.locator(".dep-node-title").allTextContents()).map((s) => s.trim()), ["右手の音階", "左手の音階", "録音を聞く"]),
  JSON.stringify(await practice.locator(".dep-node-title").allTextContents())
);
check("pc: a finished step is left out of the frame", (await practice.locator(".dep-node", { hasText: "楽譜を買う" }).count()) === 0);
check("pc: a step of another project is filtered out of the frame", (await p.locator(".dep-node", { hasText: "よその段" }).count()) === 0);
check("pc: the AI's step in a frame carries no turn mark", (await practice.locator(".dep-node", { hasText: "録音を聞く" }).locator(".dep-mine").count()) === 0);
check("pc: the parent frame is named after the parent task", ((await trip.locator(".deps-group-open").textContent()) ?? "").replace(/\s+/g, " ").trim() === `#${PARENT.seq} 旅の準備`, await trip.locator(".deps-group-open").textContent());
check("pc: the parent frame holds the children", same((await trip.locator(".dep-node-title").allTextContents()).map((s) => s.trim()), ["宿を取る", "切符を買う"]));
check("pc: chained tasks stay in the graph, not in a frame", (await p.locator(".deps-canvas .dep-node").count()) === 5 && (await groups.locator(".dep-node", { hasText: "行き先を決める" }).count()) === 0);
check("pc: single tasks are still hidden at first", (await p.locator(".deps-single-set").count()) === 0 && (await p.locator(".dep-node", { hasText: X.title }).count()) === 0);
// --- #638 の続き: 矢印のある連なりにも、計画ごとの領域を切る ---
const regions = p.locator(".deps-region");
const regionText = async (loc) => ((await loc.textContent()) ?? "").replace(/\s+/g, " ").trim();
const wataru = regions.filter({ has: p.locator(".deps-region-name", { hasText: "【渡り】" }) });
const shelf = regions.filter({ has: p.locator(".deps-region-name", { hasText: "棚を組む" }) });
check("pc: each chain is drawn as a region", (await regions.count()) === 2, String(await regions.count()));
check("pc: a region is named after the plan most of its steps carry", (await regionText(wataru.locator(".deps-region-name"))) === "【渡り】", await regionText(wataru.locator(".deps-region-name")));
check("pc: the region heading counts finished steps and the human's turns", (await regionText(wataru.locator(".deps-region-count"))) === "済み 0/5 · あなたの番 1件", await regionText(wataru.locator(".deps-region-count")));
check("pc: a chain without a plan name is named after its last step", (await regionText(shelf.locator(".deps-region-name"))) === "棚を組む" && (await regionText(shelf.locator(".deps-region-count"))) === "済み 0/2 · あなたの番 1件", await regionText(shelf.locator(".deps-region-title")));
check("pc: each region holds its own chain", (await wataru.locator(".deps-canvas .dep-node").count()) === 3 && (await shelf.locator(".deps-canvas .dep-node").count()) === 2 && (await wataru.locator(".dep-edge").count()) === 2 && (await shelf.locator(".dep-edge").count()) === 1);
check("pc: cards in a region drop the plan name the heading already says", same((await wataru.locator(".deps-canvas .dep-node-title").allTextContents()).map((s) => s.trim()), ["1 行き先を決める", "2 経路を調べる", "3 まとめる"]) && (await card(p, A).getAttribute("title")) === A.title, JSON.stringify(await wataru.locator(".deps-canvas .dep-node-title").allTextContents()));
check("pc: a step of the same plan without arrows joins the region", same((await wataru.locator(".deps-region-rest .dep-node-title").allTextContents()).map((s) => s.trim()), ["荷物を量る"]) && (await regionText(wataru.locator(".deps-region-rest-title"))) === "矢印なし 1件", JSON.stringify(await wataru.locator(".deps-region-rest .dep-node-title").allTextContents()));
check("pc: the joined step is not repeated in a frame", (await groups.locator(".dep-node", { hasText: "荷物を量る" }).count()) === 0 && (await p.locator(".dep-node", { hasText: "荷物を量る" }).count()) === 1);
check("pc: a region without such steps has no lower part", (await shelf.locator(".deps-region-rest").count()) === 0);
check("pc: a region with a single chain has one canvas and no separator", (await wataru.locator(".deps-canvas").count()) === 1 && (await p.locator(".deps-region-split").count()) === 0);
const regionBox = await wataru.boundingBox();
const lastCard = await card(p, C).boundingBox();
check("pc: the region's border wraps its whole chain", lastCard.x + lastCard.width <= regionBox.x + regionBox.width && lastCard.y + lastCard.height <= regionBox.y + regionBox.height && lastCard.y >= regionBox.y, JSON.stringify({ regionBox, lastCard }));
// 横に長い連なりを横に送っても、領域の見出しと矢印の無い段は、見える幅に留まる
const frameEl = p.locator(".deps-canvas-scroll");
const sideRoom = await frameEl.evaluate((el) => { el.scrollLeft = el.scrollWidth; return el.scrollLeft; });
await settle(p, 300);
const paneBox = await frameEl.boundingBox();
const regionHeadBox = await wataru.locator(".deps-region-title").boundingBox();
const regionRestBox = await wataru.locator(".deps-region-rest").boundingBox();
const inPane = (b) => b.x >= paneBox.x && b.x + b.width <= paneBox.x + paneBox.width + 1;
check("pc: a chain wider than the frame scrolls sideways", sideRoom > 20, String(sideRoom));
check("pc: the region heading stays in view when the chain is scrolled sideways", inPane(regionHeadBox), JSON.stringify({ paneBox, regionHeadBox }));
check("pc: the steps without arrows stay in view when the chain is scrolled sideways", inPane(regionRestBox), JSON.stringify({ paneBox, regionRestBox }));
await frameEl.evaluate((el) => { el.scrollLeft = 0; });
await settle(p, 200);
await trip.locator(".deps-group-open").click();
await p.locator(".task-modal").waitFor();
await settle();
check("pc: the parent frame's name opens the parent task", (await title()) === PARENT.title, await title());
await closeModal();

// --- #637: やる順の一覧(単発なし) ---
const pcList = await p.locator(".deps-turns").boundingBox();
const pcFrame = await p.locator(".deps-canvas-scroll").boundingBox();
check("pc: the list sits left of the graph, at the same height", pcList.x + pcList.width <= pcFrame.x + 1 && Math.abs(pcList.y - pcFrame.y) < 2 && Math.abs(pcList.height - pcFrame.height) < 2, JSON.stringify({ pcList, pcFrame }));
check("pc: the list ranks the human's turns", same(await rowTitles(), [H, A, D, R, L, K].map((t) => t.title)), JSON.stringify(await rowTitles()));
check("pc: the rows are numbered from one", same(await rowNos(), ["1", "2", "3", "4", "5", "6"]), JSON.stringify(await rowNos()));
check("pc: the heading counts the turns", ((await p.locator(".deps-turns-title").textContent()) ?? "").includes("あなたの番 6件"), await p.locator(".deps-turns-title").textContent());
check(
  "pc: the list is split into tiers with counts",
  same((await p.locator(".deps-tier").allTextContents()).map((s) => s.trim()), ["今日まで・優先 1件", "ほかを待たせている 2件", "7日以内 1件", "その他 2件"]),
  JSON.stringify(await p.locator(".deps-tier").allTextContents())
);
check("pc: the summary agrees with the list", ((await p.locator(".deps-key.mine").textContent()) ?? "").trim() === "● あなたの番 6", await p.locator(".deps-key.mine").textContent());
const whys = async (t) => (await row(p, t).locator(".deps-why").allTextContents()).map((s) => s.trim());
check("pc: an overdue row says so", same(await whys(H), [`締切 ${md(day(-1))} 超過`]) && (await row(p, H).locator(".deps-why.late").count()) === 1, JSON.stringify(await whys(H)));
check("pc: a blocking row says how many wait", same(await whys(A), ["2件が待つ"]) && same(await whys(D), ["1件が待つ"]), JSON.stringify([await whys(A), await whys(D)]));
check("pc: a planned row shows its date", same(await whys(R), [`予定 ${md(day(1))}`]), JSON.stringify(await whys(R)));
check("pc: a row without a reason shows no chip", same(await whys(K), []), JSON.stringify(await whys(K)));
// カードの札の番号は、一覧の番号と同じ
const mineText = async (t) => ((await card(p, t).locator(".dep-mine").textContent()) ?? "").replace(/\s+/g, " ").trim();
check("pc: the card's turn mark carries the same number as the list", (await mineText(H)) === "あなたの番 1" && (await mineText(A)) === "あなたの番 2" && (await mineText(K)) === "あなたの番 6", JSON.stringify([await mineText(H), await mineText(A), await mineText(K)]));
check("pc: only the due card's mark is tinted as urgent", (await card(p, H).locator(".dep-mine.now").count()) === 1 && (await card(p, A).locator(".dep-mine.now").count()) === 0);
check("pc: the overdue date on the card is marked", (await card(p, H).locator(".dep-due.late").count()) === 1 && ((await card(p, H).locator(".dep-due").textContent()) ?? "").trim() === `締切 ${md(day(-1))}`);
await p.screenshot({ path: `${SP}/find637-pc.png` });

// 一覧の行から開く。前へ/次へは、やる順で進む
await row(p, A).locator(".deps-turn").click();
await p.locator(".task-modal").waitFor();
await settle();
check("pc: a row opens its task at its place in the order", (await title()) === A.title && (await navAt()) === "2 / 6", `${await title()} ${await navAt()}`);
await p.getByLabel("次のタスクへ").click();
await settle();
check("pc: next follows the ranked order", (await title()) === D.title && (await navAt()) === "3 / 6", `${await title()} ${await navAt()}`);
await p.getByLabel("前のタスクへ").click();
await settle();
await p.getByLabel("前のタスクへ").click();
await settle();
check("pc: previous reaches the first in the order", (await title()) === H.title && (await navAt()) === "1 / 6", `${await title()} ${await navAt()}`);
await closeModal();
await card(p, R).click();
await p.locator(".task-modal").waitFor();
await settle();
check("pc: a card opens at the number on its mark", (await title()) === R.title && (await navAt()) === "4 / 6", `${await title()} ${await navAt()}`);
await closeModal();

// --- 単発も出す: 優先度の高い物が先頭に来る。枠の段は、単発の並びに重ねて出さない ---
await p.getByLabel("単発のタスクも出す").check();
await p.locator(".deps-single-set .dep-node").first().waitFor();
await settle();
check(
  "pc: single tasks list what is in no frame",
  same((await p.locator(".deps-single-set .dep-node-title").allTextContents()).map((s) => s.trim()).sort(), [X.title, Y.title, PARENT.title].sort()),
  JSON.stringify(await p.locator(".deps-single-set .dep-node-title").allTextContents())
);
check("pc: framed steps are not repeated as single tasks", (await p.locator(".dep-node", { hasText: "右手の音階" }).count()) === 1 && (await p.locator(".dep-node", { hasText: "宿を取る" }).count()) === 1);
check("pc: a high priority task leads the list", same(await rowTitles(), [X, H, A, D, R, L, PARENT, K, Y].map((t) => t.title)), JSON.stringify(await rowTitles()));
check("pc: the priority shows on the row and on the card", same(await whys(X), ["P0"]) && (await row(p, X).locator(".deps-why.pri").count()) === 1 && ((await card(p, X).locator(".dep-pri.p0").textContent()) ?? "").trim() === "P0", JSON.stringify(await whys(X)));
check("pc: cards without a priority show no priority chip", (await p.locator(".dep-pri").count()) === 1, String(await p.locator(".dep-pri").count()));
check("pc: the numbers shift with the list", (await mineText(H)) === "あなたの番 2" && (await mineText(X)) === "あなたの番 1", JSON.stringify([await mineText(H), await mineText(X)]));

// 片付いた物も出す: 済んだ段が枠に入る
await p.getByLabel("片付いた連なりも出す").check();
await practice.locator(".dep-node", { hasText: "楽譜を買う" }).waitFor({ timeout: 10_000 }).catch(() => {});
check("pc: finished steps join the frame when asked", (await practice.locator(".dep-node").count()) === 4 && (await practice.locator(".dep-node.resolved", { hasText: "楽譜を買う" }).count()) === 1, String(await practice.locator(".dep-node").count()));
check("pc: a finished step is nobody's turn", (await practice.locator(".dep-node", { hasText: "楽譜を買う" }).locator(".dep-mine").count()) === 0 && (await p.locator(".deps-turn-row").count()) === 9);
await p.getByLabel("片付いた連なりも出す").uncheck();
await practice.locator(".dep-node", { hasText: "楽譜を買う" }).waitFor({ state: "detached", timeout: 10_000 }).catch(() => {});
await settle();

// --- 探す ---
const total = await p.locator(".dep-node").count();
const search = p.locator(".deps-search input");
await search.fill("練習");
await settle(p, 300);
check("pc: searching lists every match, turns first in order", same(await rowTitles(), [R, L, T].map((t) => t.title)), JSON.stringify(await rowTitles()));
check("pc: the heading counts the matches", ((await p.locator(".deps-turns-title").textContent()) ?? "").trim() === "探した結果 3件", await p.locator(".deps-turns-title").textContent());
check("pc: matches that are turns keep their numbers, others have none", same(await rowNos(), ["5", "6", "–"]), JSON.stringify(await rowNos()));
check("pc: a match that is not a turn shows its state and owner", same(await whys(T), ["▶ 着手可 · 事業AI"]) || same(await whys(T), ["▶ 着手可 · AI"]) || /▶ 着手可 · /.test((await whys(T))[0] ?? ""), JSON.stringify(await whys(T)));
check("pc: search results carry no tier headings", (await p.locator(".deps-tier").count()) === 0);
check("pc: cards that do not match are dimmed", (await p.locator(".dep-node.dim").count()) === total - 3 && (await practice.locator(".dep-node.dim").count()) === 0, `${await p.locator(".dep-node.dim").count()} of ${total}`);
await p.screenshot({ path: `${SP}/find637-pc-search.png` });
await row(p, T).locator(".deps-turn").click();
await p.locator(".task-modal").waitFor();
await settle();
check("pc: a match that is not a turn opens too", (await title()) === T.title, await title());
await closeModal();
await search.fill("渡り　調べる");
await settle(p, 300);
check("pc: every word must match (full-width space)", same(await rowTitles(), [Bt.title]), JSON.stringify(await rowTitles()));
check("pc: a blocked match says it waits", /🔒 前提待ち/.test((await whys(Bt))[0] ?? ""), JSON.stringify(await whys(Bt)));
// 親子の計画は、段の題名に計画名が無い。計画名で探すと、枠の段も当たる
await search.fill("旅の準備");
await settle(p, 300);
check("pc: a plan's name finds the steps in its frame", same(await rowTitles(), [H, PARENT, K].map((t) => t.title)), JSON.stringify(await rowTitles()));
await search.fill(`＃${Y.seq}`);
await settle(p, 300);
check("pc: a number finds its task (full-width sign)", same(await rowTitles(), [Y.title]), JSON.stringify(await rowTitles()));
await search.fill("TABI no junbi");
await settle(p, 300);
check("pc: no match says so and dims every card", ((await p.locator(".deps-turns-empty").textContent()) ?? "").trim() === "当たるタスクがありません。" && (await p.locator(".dep-node.dim").count()) === total, await p.locator(".deps-turns-empty").textContent());
await p.locator(".deps-search-clear").click();
await settle(p, 300);
check("pc: clearing the search restores the ranked list", (await search.inputValue()) === "" && (await p.locator(".deps-turn-row").count()) === 9 && (await p.locator(".dep-node.dim").count()) === 0 && (await p.locator(".deps-tier").count()) === 4);

// プロジェクトで絞ると、枠の段も絞られる
await p.locator(".deps-toolbar select").selectOption("v637");
await settle();
check("pc: the project filter narrows a frame to its steps", (await p.locator(".deps-group").count()) === 1 && same((await p.locator(".deps-group .dep-node-title").allTextContents()).map((s) => s.trim()), ["よその段"]), JSON.stringify(await p.locator(".deps-group .dep-node-title").allTextContents()));
check("pc: the list follows the project filter", same(await rowTitles(), [Z.title]), JSON.stringify(await rowTitles()));
// 連なりのカードが絞りで消えても、領域に入った矢印の無い段は出す(絞ると消える、を防ぐ)
check("pc: a joined step survives a filter that hides its chain", (await p.locator(".deps-region").count()) === 1 && (await p.locator(".deps-region .deps-canvas").count()) === 0 && same((await p.locator(".deps-region-rest .dep-node-title").allTextContents()).map((s) => s.trim()), ["よその荷物"]), JSON.stringify(await p.locator(".deps-region-rest .dep-node-title").allTextContents()));

// --- #649: 同じ計画の連なりが2本あっても、領域は1つ。見出しと矢印の無い段は1度だけ出す ---
await p.locator(".deps-toolbar select").selectOption("w649");
await settle();
const kumi = p.locator(".deps-region");
const kumiNames = (await p.locator(".deps-region-name").allTextContents()).map((s) => s.trim());
check("pc: two unlinked chains of one plan share a single region", (await kumi.count()) === 1 && same(kumiNames, ["【組立】"]), JSON.stringify({ regions: await kumi.count(), kumiNames }));
const kumiParts = await kumi.locator(".deps-canvas").evaluateAll((els) =>
  els.map((el) => {
    const b = el.getBoundingClientRect();
    return { titles: [...el.querySelectorAll(".dep-node-title")].map((t) => t.textContent.trim()), edges: el.querySelectorAll(".dep-edge").length, top: b.top, bottom: b.bottom };
  })
);
check(
  "pc: the shared region draws each chain on its own canvas",
  same(kumiParts.map((part) => part.titles.join("→")).sort(), ["1 部品を買う→2 脚を付ける", "説明書を読む→動かしてみる→片付ける"]) && kumiParts.every((part) => part.edges === part.titles.length - 1),
  JSON.stringify(kumiParts)
);
check("pc: the chains of one region are stacked without overlap", kumiParts.length === 2 && kumiParts[0].bottom <= kumiParts[1].top, JSON.stringify(kumiParts));
// 間に矢印が無い事が分かるように、連なりの間を点線で区切る。線は、領域の幅いっぱいに引く
const kumiSplit = await kumi.locator(".deps-region-split").evaluateAll((els) =>
  els.map((el) => {
    const b = el.getBoundingClientRect();
    const r = el.closest(".deps-region").getBoundingClientRect();
    return { top: b.top, width: b.width, room: r.width, style: getComputedStyle(el).borderTopStyle };
  })
);
check(
  "pc: a dotted line separates the chains of one region",
  kumiSplit.length === 1 && kumiSplit[0].style === "dotted" && kumiSplit[0].top >= kumiParts[0].bottom + 8 && kumiSplit[0].top <= kumiParts[1].top - 8 && kumiSplit[0].width >= kumiSplit[0].room - 30,
  JSON.stringify({ kumiSplit, kumiParts })
);
check("pc: the shared heading counts both chains and the step without arrows", (await regionText(kumi.locator(".deps-region-count"))) === "済み 0/6 · あなたの番 3件", await regionText(kumi.locator(".deps-region-count")));
const kumiRestTop = (await kumi.locator(".deps-region-rest").boundingBox())?.y ?? -1;
check(
  "pc: the step without arrows appears once, below both chains",
  same((await kumi.locator(".deps-region-rest .dep-node-title").allTextContents()).map((s) => s.trim()), ["道具を借りる"]) && (await p.locator(".dep-node", { hasText: "道具を借りる" }).count()) === 1 && kumiParts.length === 2 && kumiRestTop >= kumiParts[1].bottom,
  JSON.stringify({ kumiRestTop, kumiParts })
);
check("pc: every card of both chains can be opened from the shared region", (await kumi.locator(".deps-canvas .dep-node").count()) === 5 && (await p.locator(".deps-group").count()) === 0, String(await kumi.locator(".deps-canvas .dep-node").count()));
// どちらの連なりのカードも、あなたの番の一覧と、探す対象に入る
check("pc: the turn list holds the turns of both chains", same((await rowTitles()).slice().sort(), [N1.title, M1.title, M3.title].sort()), JSON.stringify(await rowTitles()));
for (const [word, hit] of [["脚を付ける", N2], ["動かしてみる", M2]]) {
  await p.locator(".deps-search input").fill(word);
  await settle(p, 400);
  const lit = await kumi.locator(".deps-canvas .dep-node:not(.dim) .dep-node-title").allTextContents();
  check(`pc: searching finds a card of either chain (${word})`, same(lit.map((t) => t.trim()), [hit.title.replace(/^【[^】]*】/, "")]), JSON.stringify(lit));
}
await p.locator(".deps-search input").fill("");
await settle(p, 400);
await card(p, M2).click();
await p.locator(".task-modal").waitFor();
check("pc: a card of the second chain opens its task", (await title()) === M2.title, await title());
await closeModal();

// --- 図の中の場所へ動く(枠の中だけが動く) ---
await p.setViewportSize({ width: 1440, height: 560 });
await openDeps();
const frame = p.locator(".deps-canvas-scroll");
const inFrame = async (page, t) => {
  const f = await page.locator(".deps-canvas-scroll").boundingBox();
  const c = await card(page, t).boundingBox();
  return !!c && c.y >= f.y - 1 && c.y + c.height <= f.y + f.height + 1 && c.x >= f.x - 1 && c.x + c.width <= f.x + f.width + 1;
};
await frame.evaluate((el) => el.scrollTo(0, 0));
await row(p, K).scrollIntoViewIfNeeded();
check("pc: the far card starts outside the frame", !(await inFrame(p, K)));
const toolbarY = async () => (await p.locator(".deps-toolbar").boundingBox()).y;
const y0 = await toolbarY();
await row(p, K).locator(".deps-turn-locate").click();
await settle(p, 1300);
check("pc: locating scrolls the card into the frame", await inFrame(p, K));
check("pc: the located card is marked", await card(p, K).evaluate((el) => el.classList.contains("located")));
check("pc: locating moves the frame only, not the page", Math.abs((await toolbarY()) - y0) < 1, `${y0} -> ${await toolbarY()}`);
await settle(p, 2800);
check("pc: the mark fades after a while", !(await card(p, K).evaluate((el) => el.classList.contains("located"))));
// 一覧の行から開くと、図もそのカードの所まで動き、枠を光らせたままにする(詳細を閉じた後も分かる)
await frame.evaluate((el) => el.scrollTo(0, 0));
const HEAD_TITLE = (await rowTitles())[0];
await row(p, K).scrollIntoViewIfNeeded();
const y1 = await toolbarY();
await row(p, K).locator(".deps-turn").click();
await p.locator(".task-modal").waitFor();
await settle(p, 1300);
await closeModal();
check("pc: opening from a row scrolls the graph to that card", await inFrame(p, K));
check("pc: opening from a row moves the frame only, not the page", Math.abs((await toolbarY()) - y1) < 1, `${y1} -> ${await toolbarY()}`);
await settle(p, 2800);
check("pc: the opened card stays marked", await card(p, K).evaluate((el) => el.classList.contains("located")));
// 詳細の「前へ」で移ると、図も移った先のカードを追う
await row(p, K).locator(".deps-turn").click();
await p.locator(".task-modal").waitFor();
await settle();
// 並びの先頭まで戻る(単発も出しているので、先頭は優先度の高い「歯医者に行く」)
const head = [X, H, A, D, R, L, PARENT, K, Y].find((t) => t.title === HEAD_TITLE);
for (let i = 0; i < 12 && !(await p.getByLabel("前のタスクへ").isDisabled()); i++) {
  await p.getByLabel("前のタスクへ").click();
  await settle(p, 400);
}
check("pc: previous reaches the head of the order", !!head && (await title()) === head.title, await title());
await settle(p, 1000);
await closeModal();
check("pc: the graph follows previous/next to the shown task", (await inFrame(p, head)) && (await card(p, head).evaluate((el) => el.classList.contains("located"))) && !(await card(p, K).evaluate((el) => el.classList.contains("located"))));
// カードを直に押した時は、図を動かさず、枠だけ光らせる
// (押す前に、テストの道具がカードを見える所へ動かす。その後の位置と比べる)
await card(p, H).scrollIntoViewIfNeeded();
await settle(p, 400);
const scrollBefore = await frame.evaluate((el) => [el.scrollLeft, el.scrollTop]);
await card(p, H).click();
await p.locator(".task-modal").waitFor();
await settle(p, 1000);
await closeModal();
const scrollAfter = await frame.evaluate((el) => [el.scrollLeft, el.scrollTop]);
check("pc: clicking a card marks it without moving the graph", same(scrollBefore, scrollAfter) && (await card(p, H).evaluate((el) => el.classList.contains("located"))), JSON.stringify([scrollBefore, scrollAfter]));
// 図の空いた所を押すと、印が外れる
// (1段目と2段目のカードの間の、何も無い所を押す。広い画面のカードは幅260px、間は64px)
await frame.evaluate((el) => el.scrollTo(0, 0));
await frame.click({ position: { x: 294, y: 30 } });
await settle(p, 300);
check("pc: the empty spot opened nothing", (await p.locator(".task-modal").count()) === 0);
check("pc: clicking the empty graph clears the mark", (await p.locator(".dep-node.located").count()) === 0);
// 横に長い連なりの右端のカードへも動く
await p.setViewportSize({ width: 1180, height: 560 });
await settle();
await frame.evaluate((el) => el.scrollTo(0, 0));
const farRight = !(await inFrame(p, C));
await row(p, A).scrollIntoViewIfNeeded();
await p.locator(".deps-search input").fill("まとめる");
await settle(p, 300);
await row(p, C).locator(".deps-turn-locate").click();
await settle(p, 1300);
check("pc: locating reaches a card past the right edge", farRight ? await inFrame(p, C) : true, `far right: ${farRight}`);
await p.locator(".deps-search-clear").click();
await p.setViewportSize({ width: 1440, height: 900 });
check("pc: no page errors", errors.length === 0, JSON.stringify(errors));

// --- スマホ ---
const mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await mctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const m = await mctx.newPage();
const merrors = [];
m.on("pageerror", (e) => merrors.push(String(e)));
await openDeps(m);
const scrollW = () => m.evaluate(() => document.documentElement.scrollWidth);
check("phone: the page is not widened", (await scrollW()) <= 390, String(await scrollW()));
// スマホは、図と一覧を切り替えて出す(#660。一覧を図の上に置くと、図が画面の下へ押し出されて見えなかった)
const pane = () => m.evaluate(() => (document.querySelector(".deps-body").className.match(/pane-(\w+)/) ?? [])[1] ?? null);
const tabs = () => m.locator(".deps-pane-switch button").evaluateAll((els) => els.map((e) => [e.textContent.trim(), e.getAttribute("aria-selected")]));
const mframe = () =>
  m.evaluate(() => {
    const el = document.querySelector(".deps-canvas-scroll");
    const r = el.getBoundingClientRect();
    return { slack: document.documentElement.scrollHeight - window.innerHeight, top: r.top, bottom: r.bottom, height: r.height, tab: document.querySelector(".tabbar").getBoundingClientRect().top, left: el.scrollLeft, scroll: el.scrollTop, stretch: getComputedStyle(document.documentElement).overscrollBehaviorY };
  });
check("phone: the graph is shown first, with a switch to the list", (await pane()) === "graph" && JSON.stringify(await tabs()) === JSON.stringify([["図", "true"], ["あなたの番 6件", "false"]]), JSON.stringify(await tabs()));
const g = await mframe();
check("phone: the graph fills the rest of the screen, down to the tab bar", g.slack <= 1 && g.bottom <= g.tab && g.bottom >= g.tab - 12 && g.height >= 240, JSON.stringify(g));
check("phone: the page does not stretch as a whole while the graph is shown", g.stretch === "none", g.stretch);
check("phone: only the search box of the list stays above the graph", (await m.locator(".deps-search input").isVisible()) && !(await m.locator(".deps-turns-list").isVisible()) && !(await m.locator(".deps-turns-title").isVisible()));
const fontPx = await m.locator(".deps-search input").evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
check("phone: the search box does not make iOS zoom", fontPx >= 16, String(fontPx));

// 図の外(切り替えの上)から縦に払った指も、図を送る。ブラウザには渡さない(タイムラインと同じ。#652 の続き)
const mcdp = await mctx.newCDPSession(m);
const swipe = async (x, y0, dy) => {
  await mcdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: y0 }] });
  for (let i = 1; i <= 8; i++) await mcdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y0 + (dy * i) / 8 }] });
  await mcdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await settle(m, 300);
};
// 指の動きをブラウザに渡したかを記録する(渡さなかった動きは true)。画面を開き直すと消えるので、開き直した後にも呼ぶ
const watchMoves = () => m.evaluate(() => { window.__tm = []; window.addEventListener("touchmove", (e) => window.__tm.push(e.defaultPrevented)); });
await watchMoves();
const kept = () => m.evaluate(() => { const v = window.__tm; window.__tm = []; return v; });
// ブラウザに任せた指の動きか(動きが記録されていて、どれも渡している)。
// ブラウザがページを送り始めると、指の動きの知らせは間引かれる(8回動かして、5回しか届かない事があった)。3回あれば、記録が生きている
const leftAlone = (moves) => Array.isArray(moves) && moves.length >= 3 && moves.every((v) => !v);
const sw = await m.locator(".deps-pane-switch").boundingBox();
await m.evaluate(() => (document.querySelector(".deps-canvas-scroll").scrollTop = 0));
// 図の中身が枠より短い時は、送れる所までしか進まない
const room = await m.evaluate(() => { const el = document.querySelector(".deps-canvas-scroll"); return el.scrollHeight - el.clientHeight; });
await swipe(sw.x + 20, sw.y - 6, -80);
check("phone: a finger swiped up from outside the graph scrolls the graph", (await mframe()).scroll === Math.min(80, room) && (await kept()).every(Boolean), JSON.stringify({ at: (await mframe()).scroll, room }));

// 一覧へ切り替える: 全部の行を出す(畳まない)。図は隠す
await m.evaluate(() => { const el = document.querySelector(".deps-canvas-scroll"); el.scrollTop = Math.min(60, el.scrollHeight - el.clientHeight); el.scrollLeft = Math.min(30, el.scrollWidth - el.clientWidth); });
const held = await mframe();
await m.locator(".deps-pane-switch button").nth(1).tap();
await settle(m, 300);
check("phone: the list pane shows every row and hides the graph", (await pane()) === "turns" && (await m.locator(".deps-turn-row").count()) === 6 && (await m.locator(".deps-turns-more").count()) === 0 && (await mframe()).height === 0, JSON.stringify(await tabs()));
check("phone: the heading still counts every turn", ((await m.locator(".deps-turns-title").textContent()) ?? "").includes("あなたの番 6件"));
check("phone: the page may stretch again while the list is shown", (await mframe()).stretch === "auto");
const locBox = await row(m, H).locator(".deps-turn-locate").boundingBox();
const rowBox = await row(m, H).locator(".deps-turn").boundingBox();
check("phone: the row and its locate button are at least 44px", locBox.width >= 44 && locBox.height >= 44 && rowBox.height >= 44, JSON.stringify({ locBox, rowBox }));
await kept();
await swipe(sw.x + 20, sw.y - 6, -80);
check("phone: while the list is shown, a finger is left to the browser", leftAlone(await kept()));
// 選んだ方は、端末が覚える
// 開き直す(プロジェクトの絞りは、開き直すと選び直しになる)。一覧を出している間は図が隠れているので、行が出るのを待つ
await m.goto(`${B}/deps`);
await m.locator(".deps-toolbar").waitFor();
await m.locator(".deps-toolbar select").selectOption("u637");
await m.locator(".deps-turn-row").first().waitFor({ timeout: 10_000 });
await settle(m);
await watchMoves();
check("phone: the chosen pane is remembered on this device", (await pane()) === "turns" && (await m.locator(".deps-turn-row").count()) === 6, `${await pane()} ${await m.locator(".deps-turn-row").count()}`);
// 図へ戻ると、図の中の送りの位置が戻る
await m.locator(".deps-pane-switch button").nth(0).tap();
await settle(m, 300);
await m.evaluate(([l, t]) => { const el = document.querySelector(".deps-canvas-scroll"); el.scrollLeft = l; el.scrollTop = t; }, [held.left, held.scroll]);
await m.locator(".deps-pane-switch button").nth(1).tap();
await settle(m, 300);
await m.locator(".deps-pane-switch button").nth(0).tap();
await settle(m, 300);
const back = await mframe();
check("phone: coming back to the graph keeps where it was scrolled", back.scroll === held.scroll && back.left === held.left && back.height >= 240, JSON.stringify({ held, back }));
// 一覧の ◎: 図へ切り替わり、そのカードへ動く
await m.locator(".deps-pane-switch button").nth(1).tap();
await settle(m, 300);
await row(m, K).locator(".deps-turn-locate").tap();
await settle(m, 1200);
const kb = await card(m, K).boundingBox();
const fr = await mframe();
check("phone: locating switches to the graph and brings the card into it", (await pane()) === "graph" && !!kb && kb.y >= fr.top - 1 && kb.y + kb.height <= fr.bottom + 1 && (await card(m, K).evaluate((el) => el.classList.contains("located"))), JSON.stringify({ kb, fr }));
await m.screenshot({ path: `${SP}/find637-phone-locate.png` });
// 探す: 探した結果は、切り替えの名前にも出る。一覧は全部を出す
await m.locator(".deps-search input").fill("u637");
await settle(m, 300);
check("phone: while searching, the switch names the results", JSON.stringify((await tabs()).map((t) => t[0])) === JSON.stringify(["図", "探した結果 11件"]), JSON.stringify(await tabs()));
await m.locator(".deps-pane-switch button").nth(1).tap();
await settle(m, 300);
const found = await m.locator(".deps-turn-row").count();
check("phone: search results list every hit (the project name matches every card)", found === 11 && (await m.locator(".deps-turns-more").count()) === 0, String(found));
// 当たりが1件だけの時は、一覧が短く、ページは動かない。図は隠れているので、指はブラウザに任せる
await m.locator(".deps-search input").fill(H.title);
await settle(m, 300);
await m.locator(".deps-search input").blur();
const short = await m.evaluate(() => ({ rows: document.querySelectorAll(".deps-turn-row").length, slack: document.documentElement.scrollHeight - window.innerHeight }));
await kept();
await swipe(sw.x + 20, sw.y - 6, -80);
const shortMoves = await kept();
check("phone: with a short list (the page does not scroll), a finger is still left to the browser", short.rows === 1 && short.slack <= 1 && leftAlone(shortMoves), JSON.stringify({ short, shortMoves }));
await m.locator(".deps-search-clear").tap();
await settle(m, 300);
// 低い画面では、図は最小の高さで止まり、ページが動く。その時は、図の外の指をブラウザに任せる(ページを送れるように)
await m.locator(".deps-pane-switch button").nth(0).tap();
await m.setViewportSize({ width: 390, height: 430 });
await settle(m, 500);
const low = await mframe();
const lsw = await m.locator(".deps-pane-switch").boundingBox();
await kept();
await swipe(lsw.x + 20, lsw.y + lsw.height + 4, -60);
const lowMoves = await kept();
check("phone: on a low screen (the page scrolls), a finger outside the graph is left to the browser", low.slack > 1 && low.height === 240 && leftAlone(lowMoves), JSON.stringify({ low, lowMoves }));
await m.setViewportSize({ width: 390, height: 844 });
await settle(m, 500);
await m.evaluate(() => window.scrollTo(0, 0));
// 図を、上か下の端まで送っておく(次の確かめで開くタスクのカードを、枠の外へ出す)
const outOfFrame = async () => {
  const c = await card(m, H).boundingBox();
  const f = await mframe();
  return !!c && (c.y + c.height < f.top || c.y > f.bottom);
};
await m.evaluate(() => (document.querySelector(".deps-canvas-scroll").scrollTop = 0));
await settle(m, 300);
if (!(await outOfFrame())) {
  await m.evaluate(() => { const el = document.querySelector(".deps-canvas-scroll"); el.scrollTop = el.scrollHeight; });
  await settle(m, 300);
}
check("phone: (setup) the card of the next task is scrolled out of the graph", await outOfFrame());
await m.locator(".deps-pane-switch button").nth(1).tap();
await settle(m, 300);
// 一覧から詳細を開く。閉じて図へ切り替えると、そのカードが図の中に見えている
await row(m, H).locator(".deps-turn").tap();
await m.locator(".task-modal").waitFor();
await settle(m);
check("phone: a row opens its task in the order", (await title(m)) === H.title && (await navAt(m)) === "1 / 6", `${await title(m)} ${await navAt(m)}`);
check("phone: the modal is not widened", (await scrollW()) <= 390, String(await scrollW()));
await m.screenshot({ path: `${SP}/find637-phone.png` });
await closeModal(m);
await settle(m, 300);
await m.locator(".deps-pane-switch button").nth(0).tap();
await settle(m, 500);
const hb = await card(m, H).boundingBox();
const hf = await mframe();
check("phone: the task opened from the list is in view when the graph comes back", !!hb && hb.y >= hf.top - 1 && hb.y + hb.height <= hf.bottom + 1 && (await card(m, H).evaluate((el) => el.classList.contains("located"))), JSON.stringify({ hb, hf }));
check("phone: no page errors", merrors.length === 0, JSON.stringify(merrors));

await browser.close();
console.log(fail === 0 ? "ALL PASS" : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
