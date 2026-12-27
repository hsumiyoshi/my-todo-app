import { chromium } from "playwright-core";
// #1753: 文の中のタスクの番号に、今の題名と状態を添える。押すと、読んでいる場所を離れずに中身が見られる。
// 確かめる事:
// - 報告・説明・「AIの要約・現状」の番号に、題名と状態が出る。2回目・表の中・題名を書いてある所は、番号だけ
// - 番号の多い報告でも、スマホの幅(320・390)で横にはみ出さない
// - 押すと小さな窓が出る。Escape と「閉じる」で閉じ、下のタスクの窓は開いたまま。窓からタスクを開け、「戻る」で帰れる
// - 題名を直すと、開いたままの画面でも新しい題名に替わる
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => {
  if (!ok) fail++;
  console.log(ok ? "PASS" : "FAIL", n, ok ? "" : info);
};
const errors = [];
const ME = "claude-code:app-dev";
const login = await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
const human = async (method, path, data) => {
  const r = await fetch(`${B}${path}`, { method, headers: { Cookie: cookie, "content-type": "application/json" }, body: data ? JSON.stringify(data) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const mcp = async (name, args) => {
  const text = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": ME, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  const res = JSON.parse(text.split("\n").find((l) => l.startsWith("data:")).slice(5)).result;
  return res.isError ? { error: res.content[0].text } : JSON.parse(res.content[0].text);
};
const mk = async (title, extra = {}) => (await human("POST", "/api/tasks", { title, status: "todo", assigneeType: "ai", assigneeId: ME, ...extra })).json.task;

const shelf = await mk("RT1753 棚の幅と奥行きを置く場所の3か所で測る");
const color = await mk("RT1753 棚の色を選ぶ");
const done = await mk("RT1753 棚の店を探す");
await human("PATCH", `/api/tasks/${done.id}`, { status: "done" });
const many = [];
for (const n of ["釘", "板", "ねじ", "塗料", "やすり"]) many.push(await mk(`RT1753 ${n}の値段を3つの店で比べて表にする`));
const main = await mk("RT1753 棚を買う", { description: `先に #${shelf.seq} を済ませる。#${shelf.seq} は週末。\n\n| 物 | 番号 |\n|---|---|\n| 色 | #${color.seq} |` });
const report = `## 何の話か
棚を買う件です。#${done.seq} が済み、次は #${color.seq}「RT1753 棚の色を選ぶ」です。

- 残りは ${many.map((t) => `#${t.seq}`).join("・")} です
- **#${shelf.seq}** も残っています

## あなたの分
あなたの分は、ありません`;
const first = await mcp("complete_task", { id: main.id, purpose: "本を全部しまうため", report });
check("報告を出せる", !first.error, first.error);
await human("POST", `/api/review/${main.id}`, { action: "reject", reason: "色は、白でお願いします" });
const again = await mcp("complete_task", { id: main.id, report });
check("返事をもらった後の報告は、「最後に決まった事」が無いと断る", /decided に、最後に決まった事を1行/.test(again.error ?? ""), String(again.error ?? "通った").slice(0, 200));
const ok = await mcp("complete_task", { id: main.id, report, decided: "棚の色は白にする" });
check("1行を付けると、受け付ける", !ok.error, ok.error);
await mcp("set_ai_digest", { task_id: main.id, text: `幅は #${shelf.seq} で測る\n色は #${color.seq} で決める` });

const browser = await chromium.launch();
const open = async (viewport, dark = false) => {
  const small = viewport.width < 800;
  const ctx = await browser.newContext({ viewport, colorScheme: dark ? "dark" : "light", hasTouch: small, isMobile: small, timezoneId: "Asia/Tokyo" });
  const [name, value] = cookie.split("=");
  await ctx.addCookies([{ name, value, url: B }]);
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(e.message));
  return p;
};
const texts = (l) => l.locator(".task-ref").allTextContents();

for (const [w, h, dark] of [[1280, 900, false], [390, 844, false], [320, 640, true]]) {
  const p = await open({ width: w, height: h }, dark);
  const tag = `${w}px`;
  await p.goto(`${B}/tasks/${main.id}`);
  const body = p.locator(".comment-body", { hasText: "棚を買う件です" }).last();
  await body.locator(".task-ref-title").first().waitFor({ timeout: 15_000 });
  const got = await texts(body);
  check(`${tag}: 報告の番号に、題名と状態が付く`, got[0] === `#${done.seq}「RT1753 棚の店を探す」(済み)`, got[0]);
  check(`${tag}: 題名を書いてある番号には、重ねない`, got[1] === `#${color.seq}`, got[1]);
  check(`${tag}: 番号の多い行は、題名を短く切る`, many.every((t, i) => new RegExp(`^#${t.seq}「.{1,11}」\\(AIの番\\)$`).test(got[2 + i])), JSON.stringify(got.slice(2, 7)));
  check(`${tag}: 太字の中の番号にも付く`, got[7]?.startsWith(`#${shelf.seq}「RT1753 棚の幅`), got[7]);
  const desc = await texts(p.locator(".desc-render"));
  check(`${tag}: 説明の2回目の番号と、表の中は、番号だけ`, desc[0].includes("「") && desc[1] === `#${shelf.seq}` && desc[2] === `#${color.seq}`, JSON.stringify(desc));
  const digest = await texts(p.locator(".ai-digest"));
  check(`${tag}: 「AIの要約・現状」の番号も、押せる形で題名が付く`, digest.length === 2 && digest.every((t) => t.includes("「")), JSON.stringify(digest));
  const wide = await p.evaluate(() => {
    const over = [...document.querySelectorAll(".task-ref")].filter((e) => [...e.getClientRects()].some((r) => r.right > innerWidth + 0.5 || r.left < 0));
    return { page: document.documentElement.scrollWidth - document.documentElement.clientWidth, over: over.length };
  });
  check(`${tag}: 横にはみ出さない`, wide.page <= 0 && wide.over === 0, JSON.stringify(wide));
  // 長い札は、文と同じに折り返す(1つの箱になると、中の文が中央に寄り、箇条書きの点がずれる)
  check(`${tag}: 番号の札は、文の中で折り返せる`, (await body.locator(".task-ref").first().evaluate((e) => getComputedStyle(e).display)) === "inline");
  await body.scrollIntoViewIfNeeded();
  await p.screenshot({ path: `${SP}/rt1753-${w}.png` });

  // 小さな窓
  const chip = body.locator(".task-ref").first();
  await chip.click();
  const peek = p.locator(".ref-peek");
  await peek.locator(".ref-peek-title").waitFor({ timeout: 10_000 });
  check(`${tag}: 押すと、題名と状態と3行が出る`, (await peek.locator(".ref-peek-title").textContent()) === "RT1753 棚の店を探す" && (await peek.locator("dt").count()) >= 2);
  const box = await peek.boundingBox();
  check(`${tag}: 窓は、画面の中に収まる`, box.x >= 0 && box.y >= 0 && box.x + box.width <= w + 0.5 && box.y + box.height <= h + 0.5, JSON.stringify(box));
  check(`${tag}: 押す所は、高さ44px以上`, (await peek.locator("button").evaluateAll((els) => els.every((e) => e.getBoundingClientRect().height >= 44))) === true);
  const url = p.url();
  await p.screenshot({ path: `${SP}/rt1753-peek-${w}.png` });
  if (w > 800) await p.keyboard.press("Escape");
  else await peek.locator(".ref-peek-close").click();
  await peek.waitFor({ state: "detached", timeout: 5000 });
  check(`${tag}: 閉じても、画面は変わらない`, p.url() === url && (await body.isVisible()));
  check(`${tag}: 閉じると、押した番号に戻る`, await chip.evaluate((e) => e === document.activeElement));
  if (w > 800) {
    await p.keyboard.press("Enter");
    check(`${tag}: キーボードの Enter でも開く`, await peek.locator(".ref-peek-title").waitFor({ timeout: 5000 }).then(() => true, () => false));
    await p.keyboard.press("Escape");
    await peek.waitFor({ state: "detached", timeout: 5000 });
  }
  await p.context().close();
}

// タスクの窓(ホームから開いた形)の上に重ねる。Escape で、下の窓まで閉じない
{
  const p = await open({ width: 1280, height: 900 });
  await p.goto(`${B}/ai`);
  await p.waitForLoadState("networkidle");
  await p.evaluate((id) => window.dispatchEvent(new CustomEvent("todo:open-task", { detail: { id } })), main.id);
  const chip = p.locator(".task-modal .desc-render .task-ref").first();
  await chip.locator(".task-ref-title").waitFor({ timeout: 15_000 });
  await chip.click();
  await p.locator(".ref-peek-title").waitFor({ timeout: 10_000 });
  check("説明の番号を押しても、編集に入らない", (await p.locator(".task-modal .desc-input").count()) === 0);
  await p.keyboard.press("Escape");
  check("Escape は、小さな窓だけを閉じる", (await p.locator(".ref-peek").count()) === 0 && (await p.locator(".task-modal").count()) === 1);
  // 題名を直すと、開いたままの画面の番号も替わる
  await human("PATCH", `/api/tasks/${shelf.id}`, { title: "RT1753 棚の場所を決める" });
  await p.evaluate(() => window.dispatchEvent(new Event("todo:refresh")));
  await p.locator(".task-modal .desc-render .task-ref-title", { hasText: "棚の場所を決める" }).first().waitFor({ timeout: 10_000 }).catch(() => {});
  check("題名を直すと、過去の文でも今の題名になる", (await chip.textContent()).includes("RT1753 棚の場所を決める"), await chip.textContent());
  await chip.click();
  await p.locator(".ref-peek-open").click();
  await p.locator(".task-modal .modal-back").waitFor({ timeout: 10_000 });
  check("窓から開くと、「戻る」で帰れる", (await p.locator(".task-modal .title-input").inputValue()) === "RT1753 棚の場所を決める" && (await p.locator(".ref-peek").count()) === 0);
  await p.context().close();
}

check("画面の失敗が無い", errors.length === 0, errors.join(" | "));
for (const t of [shelf, color, done, main, ...many]) await human("PATCH", `/api/tasks/${t.id}`, { status: "archived" });
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
