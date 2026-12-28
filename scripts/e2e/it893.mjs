import { chromium } from "playwright-core";
// #893: もの・こと・人。項目の一覧(日付が近い物・間が空いている物・分類ごと)と項目の画面(計画の段取り→タスク・やった・直す)、
// タスクの画面から項目を選ぶ欄。プライベートAI は MCP で項目を足す。スマホの幅でも横にはみ出さない。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const H = { Cookie: COOKIE, "content-type": "application/json", origin: B };
const req = async (m, p, b) => { const r = await fetch(B + p, { method: m, headers: H, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };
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
// 日本時間の今日から n 日
const jst = (n) => new Date(Date.now() + 9 * 3600_000 + n * 86400_000).toISOString().slice(0, 10);
const PRIV = "claude-code:private";

// プライベートAI が一覧を移す
const eng = (await mcp(PRIV, "item_add", { name: "IT893 英語", category: "自分", kind: "学び", interval_days: 14, measure: "英語で30分話せる", plan: [{ text: "IT893 単語帳を1冊やる" }] })).item;
const niece = (await mcp(PRIV, "item_add", { name: "IT893 姪", category: "家族", kind: "人", dates: [{ label: "誕生日", date: jst(5).slice(5) }] })).item;
const friend = (await mcp(PRIV, "item_add", { name: "IT893 古い友だち", category: "人づきあい", kind: "人", interval_days: 14, next_move: "IT893 ご飯に誘う" })).item;
await mcp(PRIV, "item_mark", { item_id: friend.id, date: jst(-30), note: "会った" });
// 間が空いた物を、ほかに6件(6日越え)。見直しの欄は、はじめ6件まで出す
for (let i = 1; i <= 6; i++) {
  const x = (await mcp(PRIV, "item_add", { name: `IT893 習慣${i}`, category: "自分", interval_days: 14 })).item;
  await mcp(PRIV, "item_mark", { item_id: x.id, date: jst(-20) });
}
check("0 道具で足せる", eng?.id > 0 && niece?.id > 0 && friend?.id > 0, JSON.stringify(eng).slice(0, 80));

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const open = async (vp, path, extra = {}) => {
  const ctx = await browser.newContext({ viewport: vp, timezoneId: "Asia/Tokyo", ...extra });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  p.on("dialog", (d) => void d.accept());
  await p.goto(B + path);
  return { ctx, p };
};
const wide = (p) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

try {
  // 1. 一覧: 日付が近い物・間が空いている物・分類ごと
  const { ctx, p } = await open({ width: 1280, height: 900 }, "/items");
  await p.locator(".it-group").first().waitFor({ timeout: 15_000 });
  const soon = (await p.locator(".it-review.soon").textContent()) ?? "";
  check("1 日付が近い物に、姪の誕生日(あと5日)", soon.includes("IT893 姪") && soon.includes("誕生日") && soon.includes("あと5日"), soon.slice(0, 120));
  const gap = (await p.locator(".it-review.gap").textContent()) ?? "";
  check("1 間が空いている物に、古い友だち(30日前・16日越え)", gap.includes("IT893 古い友だち") && gap.includes("30日前") && gap.includes("16日越え") && gap.includes("次の一手: IT893 ご飯に誘う"), gap.slice(0, 160));
  const heads = (await p.locator(".it-group .it-h2").allTextContents()).map((t) => t.replace(/\s+\d+$/, ""));
  check("1 分類は決まった順(自分・家族・人づきあい)", heads.join("|") === "自分|家族|人づきあい", JSON.stringify(heads));
  // 差し戻し(余白が多い): 広い画面では、分類の箱と見直しの欄を2列以上に並べる。見直しの欄は、はじめ6件まで
  const cols = await p.evaluate(() => ({
    groups: getComputedStyle(document.querySelector(".it-groups")).gridTemplateColumns.split(" ").length,
    review: getComputedStyle(document.querySelector(".it-review.gap .it-review-list")).gridTemplateColumns.split(" ").length,
  }));
  check("1 PC では分類の箱と見直しの欄が2列以上", cols.groups >= 2 && cols.review >= 2, JSON.stringify(cols));
  check("1 見直しの欄は、はじめ6件・ほかを見るで全部", (await p.locator(".it-review.gap .it-review-row").count()) === 6 && ((await p.locator(".it-review.gap .it-more").textContent()) ?? "").includes("ほか 1件を見る"));
  await p.locator(".it-review.gap .it-more").click();
  check("1 ほかを見ると7件", (await p.locator(".it-review.gap .it-review-row").count()) === 7);

  // 2. 週の見直し: 準備する → タスクが起き、タスクを開くに替わる。寝かせる → 間が空いている物から消える
  await p.locator(".it-review.soon .it-review-row", { hasText: "IT893 姪" }).getByRole("button", { name: "準備する" }).click();
  await p.locator(".it-notice", { hasText: "タスク #" }).waitFor({ timeout: 10_000 });
  check("2 準備するで、タスクが起きる", ((await p.locator(".it-notice").textContent()) ?? "").includes("IT893 姪: 誕生日の準備"));
  check("2 次はタスクを開く", (await p.locator(".it-review.soon .it-review-row", { hasText: "IT893 姪" }).getByRole("button", { name: "タスクを開く" }).count()) === 1);
  await p.locator(".it-review.gap .it-review-row", { hasText: "IT893 古い友だち" }).getByRole("button", { name: "寝かせる" }).click();
  await p.locator(".it-notice", { hasText: "寝かせました" }).waitFor({ timeout: 10_000 });
  // 知らせが先に出て、一覧は読み直した後に替わる。混んでいると、すぐ数えた時にまだ残っている
  await p.locator(".it-review.gap .it-review-row", { hasText: "IT893 古い友だち" }).waitFor({ state: "detached", timeout: 10_000 }).catch(() => {});
  check("2 寝かせると、間が空いている物から消える", (await p.locator(".it-review.gap .it-review-row", { hasText: "IT893 古い友だち" }).count()) === 0);
  check("2 寝かせた印が出る", ((await p.locator(".it-row", { hasText: "IT893 古い友だち" }).textContent()) ?? "").includes("寝かせている"));
  await p.screenshot({ path: `${SP}/it893-list-pc.png`, fullPage: true });

  // 3. 項目の画面: 段取りからタスクを起こす・やった・直す
  await p.locator(".it-row-link", { hasText: "IT893 英語" }).click();
  await p.waitForURL(/\/items\/\d+$/, { timeout: 10_000 });
  await p.locator(".it-steps li").first().waitFor({ timeout: 10_000 });
  await p.locator(".it-steps li").first().getByRole("button", { name: "タスクにする" }).click();
  await p.locator(".it-steps .it-task-chip").first().waitFor({ timeout: 10_000 }).catch(() => {});
  const chip = (await p.locator(".it-steps .it-task-chip").first().textContent().catch(() => "")) ?? "";
  check("3 段取りがタスクになる(番号と Todo)", /^#\d+ Todo$/.test(chip.trim()), chip);
  check("3 結び付いたタスクに出る", ((await p.locator('[aria-label="結び付いたタスク"]').textContent()) ?? "").includes("IT893 単語帳を1冊やる"));
  await p.getByLabel("やった事のひとこと").fill("IT893 単語を20個");
  await p.getByRole("button", { name: "やった", exact: true }).click();
  await p.locator(".it-marks li").first().waitFor({ timeout: 10_000 });
  const glance = (await p.locator(".it-glance").textContent()) ?? "";
  check("3 やったで、最後に関わった日が今日", glance.includes("今日") && ((await p.locator(".it-marks").textContent()) ?? "").includes("IT893 単語を20個"), glance);
  await p.locator('[aria-label="中身"]').getByRole("button", { name: "直す" }).click();
  await p.locator(".it-edit").getByLabel("今", { exact: true }).fill("(仮) IT893 単語を覚えている");
  await p.locator(".it-edit").getByRole("button", { name: "＋ 日付を足す" }).click();
  await p.locator(".it-edit").getByLabel("日付の名前").fill("試験");
  await p.locator(".it-edit").getByLabel("日付", { exact: true }).fill(jst(40));
  await p.locator(".it-edit").getByRole("button", { name: "保存する" }).click();
  await p.locator(".it-kvs").waitFor({ timeout: 10_000 });
  const kvs = (await p.locator(".it-kvs").textContent()) ?? "";
  check("3 直すと、中身に出る。仮の値には印", kvs.includes("IT893 単語を覚えている") && kvs.includes("AI の仮の値") && kvs.includes("試験"), kvs.slice(0, 160));
  const itemCols = await p.evaluate(() => getComputedStyle(document.querySelector(".it-cols")).gridTemplateColumns.split(" ").length);
  check("3 PC の項目の画面は2列", itemCols === 2, String(itemCols));
  await p.screenshot({ path: `${SP}/it893-item-pc.png`, fullPage: true });

  // 4. タスクの画面から、項目を選ぶ・替える
  await p.locator(".it-steps .it-task-chip").first().click();
  const link = p.locator(".task-modal .task-item-link");
  await link.waitFor({ timeout: 10_000 });
  check("4 タスクの画面に、結び付いた項目が出る", ((await link.textContent()) ?? "").includes("IT893 英語"));
  await link.getByRole("button", { name: "替える" }).click();
  await link.locator("select").waitFor({ timeout: 10_000 });
  await link.locator("select").selectOption({ label: "IT893 姪" });
  await p.waitForTimeout(600);
  check("4 替えると、その項目になる", ((await link.textContent()) ?? "").includes("IT893 姪"));
  const linked = await req("GET", `/api/items/${niece.id}`);
  check("4 姪の項目に、タスクが結び付く", linked.json?.tasks?.some((t) => t.title === "IT893 単語帳を1冊やる"), JSON.stringify(linked.json?.tasks?.map((t) => t.title)));
  await p.keyboard.press("Escape");
  await ctx.close();

  // 5. スマホ: 一覧と項目の画面が、横にはみ出さない
  const m = await open({ width: 390, height: 844 }, "/items", { isMobile: true, hasTouch: true });
  await m.p.locator(".it-group").first().waitFor({ timeout: 15_000 });
  check("5 スマホの一覧で横にはみ出さない", (await wide(m.p)) <= 0, String(await wide(m.p)));
  const btn = await m.p.locator(".it-review-row .btn").first().boundingBox();
  check("5 スマホで選ぶボタンが画面の中", !!btn && btn.x >= 0 && btn.x + btn.width <= 390, JSON.stringify(btn));
  await m.p.screenshot({ path: `${SP}/it893-list-phone.png`, fullPage: true });
  await m.p.goto(`${B}/items/${eng.id}`);
  await m.p.locator(".it-glance").waitFor({ timeout: 10_000 });
  check("5 スマホの項目の画面で横にはみ出さない", (await wide(m.p)) <= 0, String(await wide(m.p)));
  await m.p.screenshot({ path: `${SP}/it893-item-phone.png`, fullPage: true });
  await m.ctx.close();
} finally {
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | ").slice(0, 200));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
