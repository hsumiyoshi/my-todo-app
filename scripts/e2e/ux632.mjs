import { chromium } from "playwright-core";
// #632: 依存図からタスクを続けて進める(あなたの番・単発のタスク・前へ/次へ・読む欄と書く欄の2列・送って AI に渡す)
// #633: 文の中のタスクの番号(#616)から、そのタスクを開く(元のタスクへ戻れる)
// #664: 2列の右の欄は、書く欄を留めて、コメントの並びだけを送る(AI の長い回答を読みながら書ける)
// #667: 2列のモーダルは窓の上へ寄せる。左の欄を送っても、右の欄は動かず、上に空きを作らない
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
const mcp = async (actor, name, args) => {
  const text = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": actor, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  const res = JSON.parse(line.slice(5)).result;
  return res.isError ? { error: res.content[0].text } : JSON.parse(res.content[0].text);
};
const mk = async (title, extra = {}, actor = BIZ) =>
  (await (await api("POST", "/api/tasks", { title, status: "todo", project: "u632", assigneeType: "human", ...extra }, actor)).json()).task;
const getTask = async (id) => (await api("GET", `/api/tasks/${id}`)).json();
const deps = (t, on) => api("PUT", `/api/tasks/${t.id}/deps`, { dependsOn: on.map((x) => x.id) }, BIZ);

// --- 作り物の計画(事業AIが作った形)と、単発のタスク ---
// 図は、同じ段の中を番号の若い順に並べる。続けて進める並びも、その順(a → b → 単発)になる
const a = await mk("【店】0-1 売る物を決める");
const b = await mk("【店】0-2 値段を決める", { description: "## 決めること\n\n値段の決まり" });
const described = await api(
  "PATCH",
  `/api/tasks/${a.id}`,
  {
    description: `## 決めること\n\n1. 売る物\n2. 道具\n\n次の段は **タスク#${b.seq}** です。無い番号は #99999 です。PR #${b.seq} は番号にしません。\n\n${"背景の説明が続きます。".repeat(40)}`,
  },
  BIZ
);
check("the business AI writes the description", described.status === 200, String(described.status));
const c = await mk("【店】1-1 仕入れ先を調べる", { assigneeType: "ai", assigneeId: BIZ });
const d = await mk("【店】1-2 見本を取り寄せる");
await deps(c, [a]);
await deps(d, [c, b]);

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
// 単発のタスクは、人間が画面から作った形にする(名前の無い鍵では書けない)
await p.goto(`${B}/deps`);
const mkHuman = async (title, extra = {}) => (await human(p, "POST", "/api/tasks", { title, status: "todo", project: "u632", ...extra })).body?.task;
const s1 = await mkHuman("単発: 書類を集める");
const s2 = await mkHuman("単発: Inbox の物", { status: "inbox" });
check("the seed is filed", [a, b, c, d, s1, s2].every((t) => t?.id), JSON.stringify([a, b, c, d, s1, s2].map((t) => t?.seq)));
check("the single tasks are the human's", s1?.createdBy === "human" && s1?.assigneeType === "human" && s2?.status === "inbox", JSON.stringify([s1?.createdBy, s1?.assigneeType, s2?.status]));
const openDeps = async (page = p) => {
  await page.goto(`${B}/deps`);
  await page.locator(".deps-toolbar").waitFor();
  await page.locator(".deps-toolbar select").selectOption("u632");
  await settle(page);
};
// 領域の中のカードは、見出しと同じ【名前】を外して出す(#638 の続き)
const bare = (t) => t.title.replace(/^【[^】]*】/, "");
const card = (page, t) => page.locator(".dep-node", { hasText: bare(t) });
const title = (page = p) => page.locator(".task-modal .title-input").inputValue();
const navAt = (page = p) => page.locator(".modal-nav-at").textContent();

await openDeps();
const alias = await human(p, "PUT", "/api/ai-sessions", { id: BIZ, alias: "事業AI" });
check("the human names the business AI", alias.status === 200, JSON.stringify(alias));
check("pc: the chain shows four cards", (await p.locator(".deps-canvas .dep-node").count()) === 4);
check("pc: the human's ready cards carry the turn mark", (await card(p, a).locator(".dep-mine").count()) === 1 && (await card(p, b).locator(".dep-mine").count()) === 1);
check("pc: the AI's card carries no turn mark", (await card(p, c).locator(".dep-mine").count()) === 0);
check("pc: a blocked card carries no turn mark", (await card(p, d).locator(".dep-mine").count()) === 0);
check("pc: the summary counts the turn marks", ((await p.locator(".deps-key.mine").textContent()) ?? "").trim() === "● あなたの番 2", await p.locator(".deps-key.mine").textContent());
check("pc: single tasks are hidden at first", (await p.locator(".deps-singles").count()) === 0);

await p.getByLabel("単発のタスクも出す").check();
await p.locator(".deps-singles .dep-node").first().waitFor();
check("pc: the toggle lists tasks without arrows", (await p.locator(".deps-singles .dep-node", { hasText: s1.title }).count()) === 1);
check("pc: inbox tasks are not listed as single tasks", (await p.locator(".dep-node", { hasText: s2.title }).count()) === 0);
check("pc: chained tasks are not repeated as single tasks", (await p.locator(".deps-singles .dep-node", { hasText: bare(a) }).count()) === 0 && (await card(p, a).count()) === 1);
check("pc: the summary counts single tasks too", ((await p.locator(".deps-key.mine").textContent()) ?? "").trim() === "● あなたの番 3", await p.locator(".deps-key.mine").textContent());
await p.screenshot({ path: `${SP}/ux632-pc-deps.png` });
await openDeps();
await p.locator(".deps-singles .dep-node").first().waitFor({ timeout: 10_000 }).catch(() => {});
check("pc: the toggle is remembered after a reload", (await p.getByLabel("単発のタスクも出す").isChecked()) && (await p.locator(".deps-singles .dep-node").count()) >= 1);
// 読み込みが前後しても、単発のタスクが消えない。単発なしの読み込みを遅らせ、後から返るようにして確かめる
// (覚えを読む前の読み込みが後から返り、単発のタスクが消えることがあった)
// 画面は、計画の枠(#638)をいつも頼む。単発なしの読み込みは ?groups=1 か ?groups=1&all=1 になる
let plainLoads = 0;
await p.route(/\/api\/deps\?groups=1(&all=1)?$/, async (route) => {
  plainLoads++;
  await new Promise((r) => setTimeout(r, 900));
  await route.continue();
});
await openDeps();
await p.locator(".deps-singles .dep-node").first().waitFor({ timeout: 10_000 }).catch(() => {});
await settle(p, 1600);
check("pc: a slow earlier load does not wipe the single tasks", (await p.locator(".deps-singles .dep-node").count()) >= 1, `plain loads: ${plainLoads}`);
check("pc: the page does not load the graph before it knows the toggle", plainLoads === 0, String(plainLoads));
// 切り替えを外して、すぐ入れ直す。遅れて返る「単発なし」の結果で、入れ直した後の単発が消えない
await p.getByLabel("単発のタスクも出す").uncheck();
await p.getByLabel("単発のタスクも出す").check();
await p.locator(".deps-singles .dep-node").first().waitFor({ timeout: 10_000 }).catch(() => {});
await settle(p, 1600);
check("pc: toggling off and on quickly keeps the single tasks", (await p.locator(".deps-singles .dep-node").count()) >= 1 && plainLoads >= 1, `plain loads: ${plainLoads}`);
await p.unroute(/\/api\/deps\?groups=1(&all=1)?$/);

// --- 2列の詳細と、前へ/次へ ---
await card(p, a).click();
await p.locator(".task-modal .detail-side").waitFor();
await settle();
const mainBox = await p.locator(".task-modal .detail-main").boundingBox();
const sideBox = await p.locator(".task-modal .detail-side").boundingBox();
check("pc: the comments sit right of the description", sideBox.x >= mainBox.x + mainBox.width - 2 && Math.abs(sideBox.y - mainBox.y) < 80, JSON.stringify({ mainBox, sideBox }));
const boxOf = (sel) => p.locator(sel).first().boundingBox();
const commentBox = await boxOf(".task-modal .comment-box textarea");
check("pc: the comment box is on screen without scrolling", commentBox.y > 0 && commentBox.y + commentBox.height < 900, JSON.stringify(commentBox));
check("pc: the description is long enough to scroll", mainBox.height > 0 && (await p.locator(".task-modal .desc-render").count()) === 1);
await p.locator(".modal-overlay").evaluate((el) => el.scrollTo({ top: 400 }));
await settle(p, 300);
const stuck = await boxOf(".task-modal .comment-box textarea");
check("pc: the comment box stays on screen while the description scrolls", stuck.y >= 0 && stuck.y + stuck.height < 900, JSON.stringify(stuck));
await p.locator(".modal-overlay").evaluate((el) => el.scrollTo({ top: 0 }));
check("pc: the modal shows the place in the queue", (await navAt()) === "1 / 3", await navAt());
check("pc: there is no previous task at the head", await p.getByLabel("前のタスクへ").isDisabled());
await p.getByLabel("次のタスクへ").click();
await settle();
check("pc: next moves to the next card in turn", (await title()) === b.title && (await navAt()) === "2 / 3", await title());
await p.getByLabel("次のタスクへ").click();
await settle();
check("pc: next reaches the single task", (await title()) === s1.title && (await navAt()) === "3 / 3", await title());
check("pc: there is no next task at the tail", await p.getByLabel("次のタスクへ").isDisabled());
await p.getByLabel("前のタスクへ").click();
await settle();
await p.getByLabel("前のタスクへ").click();
await settle();
check("pc: previous goes back to the head", (await title()) === a.title && (await navAt()) === "1 / 3", await title());

// --- #633: 文の中の番号から開く ---
const refs = p.locator(".task-modal .desc-render .task-ref");
await refs.first().locator(".task-ref-title").waitFor({ timeout: 10_000 }).catch(() => {});
const refTexts = await refs.allTextContents();
check("pc: task numbers in the description become links, PR numbers and unknown numbers do not", refTexts.length === 1 && refTexts[0].startsWith(`#${b.seq}`), JSON.stringify(refTexts));
check("pc: an unknown number stays as plain text", ((await p.locator(".task-modal .desc-render").textContent()) ?? "").includes("#99999"));
check("pc: a number inside bold text is a link too", (await p.locator(".task-modal .desc-render strong .task-ref").count()) === 1);
await refs.first().click();
await p.locator(".ref-peek-open").click();
await settle();
check("pc: clicking a number opens that task", (await title()) === b.title, await title());
check("pc: the opened task offers a way back", (await p.locator(".modal-back").count()) === 1);
await p.screenshot({ path: `${SP}/ux632-pc-ref.png` });
await p.locator(".modal-back").click();
await settle();
check("pc: back returns to the task that held the number", (await title()) === a.title && (await p.locator(".modal-back").count()) === 0, await title());
check("pc: clicking a number did not start editing the description", (await p.locator(".task-modal .desc-input").count()) === 0 && (await p.locator(".task-modal .desc-render").count()) === 1);
check("pc: the queue survives the detour", (await navAt()) === "1 / 3", await navAt());

// --- 送って AI に渡す ---
const handBtn = p.locator(".task-modal .hand-over-btn");
check("pc: a task made by a named AI is handed back to that AI", (await handBtn.textContent()) === "「事業AI」に渡す", await handBtn.textContent());

// 30回目のレビュー: 渡すボタンは、いつも「コメント」の下の行に置く。文を書いても、送っても、「コメント」は動かない。
// 同じ行に並べていた時は、「コメント」の二度押しの2回目が渡すボタンに当たり、担当が AI に替わった
const sendBtn = p.locator(".task-modal .comment-actions > button");
const rectOf = async (l) => {
  const r = await l.boundingBox();
  return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
};
const underPoint = (x, y) => p.evaluate(([px, py]) => document.elementFromPoint(px, py)?.closest("button")?.className ?? "", [x, y]);
const sendEmpty = await rectOf(sendBtn);
const handEmpty = await rectOf(handBtn);
check("pc: the hand-over button sits on its own row under the comment button", handEmpty.y >= sendEmpty.y + sendEmpty.h, JSON.stringify({ sendEmpty, handEmpty }));
for (const [gap, text] of [[null, "先に、一言だけ送ります"], [150, "急いで、もう一言送ります"]]) {
  await p.locator(".task-modal .comment-box textarea").fill(text);
  const sendTyped = await rectOf(sendBtn);
  const handTyped = await rectOf(handBtn);
  check(`pc: writing does not move the comment button (${gap ?? "slow"})`, sendTyped.x === sendEmpty.x && sendTyped.y === sendEmpty.y, JSON.stringify({ sendEmpty, sendTyped }));
  check(`pc: the longer hand-over label stays on its own row (${gap ?? "slow"})`, (await handBtn.textContent()) === "送って「事業AI」に渡す" && handTyped.y === handEmpty.y, JSON.stringify({ handEmpty, handTyped }));
  // 「コメント」を、同じ位置で2回押す。1つ目は送り終わるのを待ってから、2つ目は急いだ二度押し(150ms)
  const px = sendTyped.x + sendTyped.w / 2;
  const py = sendTyped.y + sendTyped.h / 2;
  await p.mouse.click(px, py);
  if (gap === null) await p.waitForFunction(() => document.querySelector(".task-modal .comment-box textarea")?.value === "");
  else await p.waitForTimeout(gap);
  await p.mouse.click(px, py);
  await p.waitForFunction(() => document.querySelector(".task-modal .comment-box textarea")?.value === "");
  await settle(p, 800);
  const hit = await underPoint(px, py);
  check(`pc: after sending, the pressed spot is still the comment button (${gap ?? "slow"})`, hit.split(" ").includes("btn") && !hit.includes("hand-over"), hit);
  const twice = await getTask(a.id);
  const posted = (twice.activity ?? []).filter((x) => x.action === "comment" && JSON.parse(x.detail ?? "{}").text === text).length;
  check(`pc: pressing the comment button twice does not hand the task over (${gap ?? "slow"})`, twice.task.assigneeType === "human" && (await p.locator(".app-toast", { hasText: "担当を" }).count()) === 0, JSON.stringify([twice.task.assigneeType, twice.task.assigneeId]));
  check(`pc: pressing the comment button twice posts the text once (${gap ?? "slow"})`, posted === 1, String(posted));
}
await p.locator(".task-modal .comment-box textarea").fill("売る物は、革の小物にします");
check("pc: the button says it sends the text too", (await handBtn.textContent()) === "送って「事業AI」に渡す", await handBtn.textContent());
await p.screenshot({ path: `${SP}/ux632-pc-modal.png` });
await handBtn.click();
await p.locator(".app-toast", { hasText: "担当を「事業AI」に変えました" }).waitFor();
await settle(p, 1500);
let ta = await getTask(a.id);
const commentsOf = (t) => (t.activity ?? []).filter((x) => x.action === "comment").map((x) => JSON.parse(x.detail ?? "{}").text);
check("pc: the text is posted as a comment", commentsOf(ta).includes("売る物は、革の小物にします"), JSON.stringify(commentsOf(ta)));
check("pc: the task is handed to the business AI", ta.task.assigneeType === "ai" && ta.task.assigneeId === BIZ && ta.task.status === "todo", JSON.stringify([ta.task.assigneeType, ta.task.assigneeId, ta.task.status]));
check("pc: the hand-over button leaves once the AI has the task", (await p.locator(".task-modal .hand-over").count()) === 0);
check("pc: the comment box is emptied", (await p.locator(".task-modal .comment-box textarea").inputValue()) === "");
await p.locator(".app-toast", { hasText: "担当を「事業AI」に変えました" }).getByRole("button", { name: "取り消す" }).click();
await settle(p, 1500);
ta = await getTask(a.id);
check("pc: undo gives the task back to the human", ta.task.assigneeType === "human" && (await p.locator(".task-modal .hand-over").count()) === 1, JSON.stringify([ta.task.assigneeType, ta.task.assigneeId]));
check("pc: undo keeps the comment", commentsOf(ta).includes("売る物は、革の小物にします"));

// 人間が作った単発: 渡す先は AI(どれでも)。選び直すと覚える
await p.getByLabel("次のタスクへ").click();
await settle();
await p.getByLabel("次のタスクへ").click();
await settle();
check("pc: the queue reaches the single task again", (await title()) === s1.title, await title());
check("pc: a task made by the human goes to any AI at first", (await handBtn.textContent()) === "「AI(どれでも)」に渡す", await handBtn.textContent());
await p.locator(".task-modal .hand-over-to").selectOption(BIZ);
check("pc: picking another AI renames the button", (await handBtn.textContent()) === "「事業AI」に渡す", await handBtn.textContent());
check("pc: the pick is remembered on this device", (await p.evaluate(() => localStorage.getItem("todo:hand-to"))) === BIZ);
await handBtn.click();
await p.locator(".app-toast", { hasText: "担当を「事業AI」に変えました" }).waitFor();
await settle(p, 1500);
const ts1 = await getTask(s1.id);
check("pc: handing over without text only changes the assignee", ts1.task.assigneeType === "ai" && ts1.task.assigneeId === BIZ && commentsOf(ts1).length === 0, JSON.stringify([ts1.task.assigneeType, commentsOf(ts1)]));
// #823: AI に渡した物を、同じ所の「自分の担当にする」で戻せる(前は担当の欄を選び直すしかなかった)
const takeBtn = p.locator(".task-modal .take-back-btn");
await takeBtn.waitFor({ timeout: 5_000 });
check("pc: a task the AI has not started offers taking it back", (await takeBtn.textContent()) === "自分の担当にする" && (await p.locator(".task-modal .hand-over").count()) === 0, await takeBtn.textContent());
await p.locator(".task-modal .comment-box textarea").fill("やっぱり自分で決めます");
check("pc: the take-back button says it sends the text too", (await takeBtn.textContent()) === "送って自分の担当にする", await takeBtn.textContent());
await takeBtn.click();
await p.locator(".app-toast", { hasText: "担当を「自分」に戻しました" }).waitFor();
await settle(p, 1500);
const back = await getTask(s1.id);
check("pc: taking back makes the task the human's and posts the text", back.task.assigneeType === "human" && commentsOf(back).includes("やっぱり自分で決めます"), JSON.stringify([back.task.assigneeType, commentsOf(back)]));
check("pc: after taking back, the hand-over button returns", (await p.locator(".task-modal .hand-over-btn").count()) === 1 && (await takeBtn.count()) === 0);
await p.screenshot({ path: `${SP}/ux632-take-back.png` });
await handBtn.click();
await p.locator(".app-toast", { hasText: "担当を「事業AI」に変えました" }).last().waitFor();
await settle(p, 1500);
await p.locator(".modal-close").click();
await settle(p, 300);

// Inbox の物は、渡すと Todo へ移る。並びを渡さずに開いた詳細には、前へ/次へが出ない
const openById = (page, id) => page.evaluate((id) => window.dispatchEvent(new CustomEvent("todo:open-task", { detail: { id } })), id);
await openById(p, s2.id);
await p.locator(".task-modal .hand-over-btn").waitFor();
await settle();
check("pc: a task opened without a queue has no previous/next", (await p.locator(".modal-nav").count()) === 0);
check("pc: the remembered AI is offered for the next task", (await handBtn.textContent()) === "「事業AI」に渡す", await handBtn.textContent());
await handBtn.click();
await p.locator(".app-toast", { hasText: "Todo に移しました" }).waitFor();
await settle(p, 1500);
const ts2 = await getTask(s2.id);
check("pc: an inbox task moves to Todo when handed over", ts2.task.status === "todo" && ts2.task.assigneeType === "ai", JSON.stringify([ts2.task.status, ts2.task.assigneeType]));
await p.locator(".modal-close").click();
await settle(p, 300);

// AI の担当の物には、渡すボタンを出さない。質問の文の番号もリンクになる
const asked = await mcp(BIZ, "ask_human", { purpose: "画面の流れを試すため", task_id: c.id, question: `タスク#${a.seq} を先に決めてください。どちらにしますか`, options: ["A", "B"] });
check("the business AI asks a question that names another task", !asked.error, JSON.stringify(asked).slice(0, 200));
await openById(p, c.id);
await p.locator(".task-modal .question-text").first().waitFor();
await settle();
check("pc: a task the AI holds has no hand-over button", (await p.locator(".task-modal .hand-over").count()) === 0);
check("pc: task numbers in a question are links", (await p.locator(".task-modal .question-text .task-ref").allTextContents()).join("|").startsWith(`#${a.seq}`));
await p.locator(".task-modal .question-text .task-ref").click();
await p.locator(".ref-peek-open").click();
await settle();
check("pc: a number in a question opens that task, with a way back", (await title()) === a.title && (await p.locator(".modal-back").count()) === 1, await title());
await p.locator(".modal-close").click();
await settle(p, 300);
await openById(p, a.id);
await p.locator(".task-modal .detail-side").waitFor();
check("pc: closing forgets the way back", (await p.locator(".modal-back").count()) === 0);
await p.locator(".modal-close").click();

// 図に戻ると、質問の付いた AI のカードが「あなたの番」になっている
await openDeps();
check("pc: a card whose AI asked a question becomes the human's turn", (await card(p, c).locator(".dep-mine").count()) === 1);

// --- #664: AI の長い回答を読み進めても、書く欄が見えている ---
// 図の並びに混ざらないよう、別のプロジェクトに作る
// 説明も長くする(左の欄を送れる長さ。#667 の確かめで使う)
const r = await mk("売り方を調べる", { project: "u664", assigneeType: "ai", assigneeId: BIZ, description: Array.from({ length: 70 }, (_, i) => `- 説明の${i + 1}行目です`).join("\n") });
for (const text of ["古いコメント 1", "古いコメント 2"]) await api("POST", `/api/tasks/${r.id}/comments`, { text }, BIZ);
const answer = `## 答え\n\n${Array.from({ length: 60 }, (_, i) => `${i + 1}. 調べた事の${i + 1}番目です`).join("\n")}\n\n回答の終わりです`;
const answered = await api("POST", `/api/tasks/${r.id}/comments`, { text: answer }, BIZ);
check("the business AI posts a long answer", answered.status === 201, String(answered.status));
await openById(p, r.id);
await p.locator(".task-modal .comment-card").first().waitFor();
await settle();
const reader = p.locator(".task-modal .activity-scroll");
const readerAt = () => reader.evaluate((el) => ({ top: Math.round(el.scrollTop), room: el.scrollHeight - el.clientHeight }));
const writeBox = () => boxOf(".task-modal .comment-box textarea");
const answerEnd = p.locator(".task-modal .comment-body").getByText("回答の終わりです");
// 読む所の枠の中に、見えているか(枠の外へ切れている物は、位置があっても見えない)
const inReader = async (loc) => {
  const [rb, b] = [await reader.boundingBox(), await loc.boundingBox()];
  return !!b && b.y >= rb.y - 1 && b.y + b.height <= rb.y + rb.height + 1;
};
const sideAt = await p.locator(".task-modal .detail-side").boundingBox();
// --- #667: 左の欄(説明)を送っても、右の欄は動かない。右の欄の上に、空きを作らない ---
const sideHead = () => p.locator(".task-modal .detail-side .section-heading").first().boundingBox();
const head0 = await sideHead();
check("pc: the comment column starts near the top of the window", head0.y < 90, JSON.stringify(head0));
check("pc: the comment column reaches down to the window's bottom margin", sideAt.y + sideAt.height <= 900 - 15 && sideAt.y + sideAt.height >= 900 - 20, JSON.stringify(sideAt));
await p.locator(".modal-overlay").evaluate((el) => el.scrollTo({ top: 600 }));
await settle(p, 300);
const scrolled = await p.locator(".modal-overlay").evaluate((el) => el.scrollTop);
const head1 = await sideHead();
const side1 = await p.locator(".task-modal .detail-side").boundingBox();
check("pc: the description is long enough to scroll the left column", scrolled >= 500, String(scrolled));
check("pc: the comment column stays put while the left column scrolls", Math.abs(head1.y - head0.y) <= 1 && Math.abs(side1.height - sideAt.height) <= 1, JSON.stringify({ head0, head1, h0: sideAt.height, h1: side1.height }));
await p.screenshot({ path: `${SP}/ux667-pc-left-scrolled.png` });
await p.locator(".modal-overlay").evaluate((el) => el.scrollTo({ top: 0 }));
await settle(p, 300);
const wb0 = await writeBox();
check("pc: the long answer does not fit in the comment column", (await readerAt()).room > 300, JSON.stringify(await readerAt()));
check("pc: the end of the answer starts out of sight", !(await inReader(answerEnd)));
const rb = await reader.boundingBox();
await p.mouse.move(rb.x + rb.width / 2, rb.y + rb.height / 2);
for (let i = 0; i < 20; i++) {
  const at = await readerAt();
  if (at.top >= at.room - 1) break;
  await p.mouse.wheel(0, 400);
  await settle(p, 120);
}
const wb1 = await writeBox();
check("pc: the wheel over the comments reads on to the end of the answer", await inReader(answerEnd), JSON.stringify(await readerAt()));
check("pc: the comment box stays put while the answer scrolls", Math.abs(wb1.y - wb0.y) < 1 && wb1.y >= sideAt.y && wb1.y + wb1.height < 900, JSON.stringify({ wb0, wb1 }));
check("pc: the comment box and the end of the answer are on screen together", wb1.y + wb1.height <= (await answerEnd.boundingBox()).y, JSON.stringify(wb1));
const headAt = await p.locator(".task-modal .detail-side .section-heading").first().boundingBox();
check("pc: the comment heading stays above the box", headAt.y >= sideAt.y && headAt.y + headAt.height <= wb1.y + 1, JSON.stringify(headAt));
check("pc: reading the answer does not scroll the description", (await p.locator(".modal-overlay").evaluate((el) => el.scrollTop)) === 0);
await p.screenshot({ path: `${SP}/ux664-pc-reading.png` });
// 読み進めた所で書いて送る。読んでいる場所は動かず、見出しの件数が増える
const endY0 = (await answerEnd.boundingBox()).y;
await p.locator(".task-modal .comment-box textarea").fill("60番目を、もう少し詳しく知りたいです");
await p.keyboard.press("Control+Enter");
await p.locator(".task-modal .detail-side .section-heading", { hasText: "コメント(4)" }).waitFor({ timeout: 5000 }).catch(() => {});
await settle(p, 400);
const tr = await getTask(r.id);
check("pc: a comment written while reading is posted", commentsOf(tr).includes("60番目を、もう少し詳しく知りたいです"), JSON.stringify(commentsOf(tr).map((x) => x.slice(0, 20))));
check("pc: the heading counts the new comment", (await p.locator(".task-modal .detail-side .section-heading").first().textContent()).includes("コメント(4)"));
const endY1 = (await answerEnd.boundingBox()).y;
check("pc: posting keeps the place in the answer", (await inReader(answerEnd)) && Math.abs(endY1 - endY0) < 2, JSON.stringify({ endY0, endY1, at: await readerAt() }));
// 長い下書きは、入力欄の中を送る。読む所を押し出さない
const draft = Array.from({ length: 40 }, (_, i) => `下書きの${i + 1}行目`).join("\n");
await p.locator(".task-modal .comment-box textarea").fill(draft);
await settle(p, 300);
const wb2 = await writeBox();
const rb2 = await reader.boundingBox();
const draftAt = await p.locator(".task-modal .comment-box textarea").evaluate((el) => ({ more: el.scrollHeight - el.clientHeight, flow: getComputedStyle(el).overflowY }));
check("pc: a long draft stops growing and scrolls inside the box", wb2.height <= 322 && draftAt.more > 100 && draftAt.flow === "auto", JSON.stringify({ h: wb2.height, draftAt }));
check("pc: a long draft leaves room to read the answer", rb2.height >= 200 && rb2.y + rb2.height <= 900, JSON.stringify(rb2));
await p.locator(".task-modal .comment-box textarea").fill("");
await p.locator(".modal-close").click();
await settle(p, 300);

// 中くらいの幅では、今までどおり縦に並ぶ
await p.setViewportSize({ width: 1000, height: 800 });
await openById(p, b.id);
await p.locator(".task-modal .detail-side").waitFor();
await settle();
const mm = await p.locator(".task-modal .detail-main").boundingBox();
const ms = await p.locator(".task-modal .detail-side").boundingBox();
check("medium width: the detail stays in one column", ms.y >= mm.y + mm.height - 2 && Math.abs(ms.x - mm.x) < 4, JSON.stringify({ mm, ms }));
await p.locator(".modal-close").click();
await settle(p, 300);
// 縦に並ぶ時は、コメントの並びを枠に入れない(画面ごと送って、最後まで読める)
const unboxed = (page) =>
  page.locator(".task-modal .activity-scroll").evaluate((el) => ({ flow: getComputedStyle(el).overflowY, cut: el.scrollHeight - el.clientHeight }));
await openById(p, r.id);
await p.locator(".task-modal .comment-card").first().waitFor();
await settle();
const mu = await unboxed(p);
check("medium width: the comments are not boxed in", mu.flow === "visible" && mu.cut <= 1, JSON.stringify(mu));
await p.locator(".modal-overlay").evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
await settle(p, 300);
const me = await answerEnd.boundingBox();
check("medium width: the page scrolls to the end of the answer", !!me && me.y >= 0 && me.y + me.height <= 800, JSON.stringify(me));
await p.locator(".modal-close").click();
check("pc: no page errors", errors.length === 0, JSON.stringify(errors));

// --- スマホ ---
const mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await mctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const m = await mctx.newPage();
const merrors = [];
m.on("pageerror", (e) => merrors.push(String(e)));
await openDeps(m);
await m.getByLabel("単発のタスクも出す").check();
await m.locator(".deps-singles").waitFor().catch(() => {});
await settle(m);
const scrollW = () => m.evaluate(() => document.documentElement.scrollWidth);
check("phone: the page is not widened", (await scrollW()) <= 390, String(await scrollW()));
await card(m, b).scrollIntoViewIfNeeded();
await card(m, b).tap();
await m.locator(".task-modal .detail-side").waitFor();
await settle(m);
const pm = await m.locator(".task-modal .detail-main").boundingBox();
const ps = await m.locator(".task-modal .detail-side").boundingBox();
check("phone: the detail stays in one column", ps.y >= pm.y + pm.height - 2, JSON.stringify({ pm, ps }));
const navBox = await m.locator(".modal-nav").boundingBox();
const headBox = await m.locator(".task-modal .modal-head").boundingBox();
const closeBox = await m.locator(".task-modal .modal-close").boundingBox();
check("phone: previous/next sits above the heading row without overlap", navBox.y + navBox.height <= headBox.y + 1, JSON.stringify({ navBox, headBox }));
check("phone: previous/next does not cover the close button", navBox.x + navBox.width <= closeBox.x + 1, JSON.stringify({ navBox, closeBox }));
const nextBox = await m.getByLabel("次のタスクへ").boundingBox();
check("phone: the next button is at least 44px tall", nextBox.height >= 44, JSON.stringify(nextBox));
await m.locator(".task-modal .hand-over-btn").scrollIntoViewIfNeeded();
const hb = await m.locator(".task-modal .hand-over-btn").boundingBox();
const pick = await m.locator(".task-modal .hand-over-pick").boundingBox();
check("phone: the hand-over button and its picker are at least 44px", hb.height >= 44 && pick.width >= 44 && pick.height >= 44, JSON.stringify({ hb, pick }));
check("phone: the hand-over row stays inside the screen", hb.x >= 0 && pick.x + pick.width <= 390, JSON.stringify({ hb, pick }));
const sendPhone = await m.locator(".task-modal .comment-actions > button").boundingBox();
check("phone: the hand-over button sits on its own row under the comment button", hb.y >= sendPhone.y + sendPhone.height, JSON.stringify({ sendPhone, hb }));
check("phone: the modal is not widened", (await scrollW()) <= 390, String(await scrollW()));
await m.screenshot({ path: `${SP}/ux632-phone-modal.png` });
// #664: スマホでは、書く欄を留めない(画面ごと送る)
await m.locator(".task-modal .modal-close").tap();
await settle(m, 400);
await openById(m, r.id);
await m.locator(".task-modal .comment-card").first().waitFor();
await settle(m);
const pu = await unboxed(m);
const pw = await m.locator(".task-modal .comment-box textarea").boundingBox();
const pc1 = await m.locator(".task-modal .comment-card").first().boundingBox();
check("phone: the comments are not boxed in", pu.flow === "visible" && pu.cut <= 1, JSON.stringify(pu));
check("phone: the comment box sits above the comments, in the flow", pw.y + pw.height <= pc1.y, JSON.stringify({ pw, pc1 }));
check("phone: the long answer does not widen the modal", (await scrollW()) <= 390, String(await scrollW()));
check("phone: no page errors", merrors.length === 0, JSON.stringify(merrors));

await browser.close();
console.log(fail === 0 ? "ALL PASS" : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
