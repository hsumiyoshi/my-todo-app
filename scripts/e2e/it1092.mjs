import { chromium } from "playwright-core";
// #1092: もの・こと・人のカードに、関わり方の印(毎日関わる・1か月ごとに確かめる・日付が来たら・必要な時だけ)と、どういう物を出す。
// 決めていない物は、間と日付から読む。項目の画面の「直す」と、一覧の「項目を足す」で選べる。スマホの幅でも横にはみ出さない。
// scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];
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
const PRIV = "claude-code:private";

// 4つの関わり方と、決めていない物(間から読む・日付から読む・どれも無い)
const mother = (await mcp(PRIV, "item_add", { name: "IT1092 母", category: "家族", kind: "人", what: "IT1092 毎朝電話で話す", relation: "daily", interval_days: 30 })).item;
const car = (await mcp(PRIV, "item_add", { name: "IT1092 車", category: "住まいと物", kind: "物", what: "IT1092 週末に乗る軽自動車", interval_days: 30 })).item;
const niece = (await mcp(PRIV, "item_add", { name: "IT1092 姪", category: "家族", kind: "人", what: "IT1092 妹の娘", dates: [{ label: "誕生日", date: "08-01" }] })).item;
const tax = (await mcp(PRIV, "item_add", { name: "IT1092 税理士", category: "お金", kind: "人", what: "IT1092 確定申告で頼む人", relation: "asNeeded" })).item;
const plant = (await mcp(PRIV, "item_add", { name: "IT1092 鉢植え", category: "住まいと物", kind: "生き物", what: "IT1092 ベランダのオリーブ" })).item;
// 日付が近い物(毎日関わる)と、間が空いている物(間から読む)。2回目の差し戻し「日付が近い物・間が空いている物には出ないのね」
const jst = (n) => new Date(Date.now() + 9 * 3600_000 + n * 86400_000).toISOString().slice(0, 10);
const grandma = (await mcp(PRIV, "item_add", { name: "IT1092 おばあちゃん", category: "家族", kind: "人", what: "IT1092 父方の祖母", relation: "daily", dates: [{ label: "誕生日", date: jst(3).slice(5) }] })).item;
const friend = (await mcp(PRIV, "item_add", { name: "IT1092 古い友だち", category: "人づきあい", kind: "人", interval_days: 14 })).item;
await mcp(PRIV, "item_mark", { item_id: friend.id, date: jst(-30), note: "会った" });
// 長い「今」と、長い題名のタスクの次の日付(差し戻し「見切れているカードが散見される」の再現)
const LONG = "IT1092 " + "週末に部品を買いに行き、組み立ての続きをして、写真を撮って記録に残す。".repeat(4);
const robot = (await mcp(PRIV, "item_add", { name: "IT1092 長い物", category: "自分", kind: "計画と決め事", what: LONG, now: LONG, interval_days: 91 })).item;
const COOKIE = (await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) })).headers.get("set-cookie").split(";")[0];
const longTask = await fetch(`${B}/api/tasks`, {
  method: "POST",
  headers: { Cookie: COOKIE, "content-type": "application/json", origin: B },
  body: JSON.stringify({ title: LONG.slice(0, 120), status: "todo", dueDate: "2099-01-01" }),
}).then((r) => r.json());
await mcp(PRIV, "item_link", { task_id: longTask.task.id, item_id: robot.id });
check("0 道具で関わり方を決めて足せる", mother?.relation === "daily" && tax?.relation === "asNeeded" && car?.relation === null, JSON.stringify([mother?.relation, tax?.relation, car?.relation]));

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const open = async (vp, path, extra = {}) => {
  const ctx = await browser.newContext({ viewport: vp, timezoneId: "Asia/Tokyo", ...extra });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(B + path);
  return { ctx, p };
};
const wide = (p) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const card = (p, name) => p.locator(".it-group .it-row").filter({ hasText: name });

try {
  // 1. 一覧のカード: 関わり方の印と、どういう物
  const { ctx, p } = await open({ width: 1280, height: 900 }, "/items");
  await p.locator(".it-group").first().waitFor({ timeout: 15_000 });
  check("1 毎日関わる物は、塗りの印", (await card(p, "IT1092 母").locator(".it-rel.rel-daily").textContent()) === "毎日関わる");
  check("1 毎日関わる物でも、間は様子の行に出る", (await card(p, "IT1092 母").locator(".it-meta").textContent()).includes("1か月ごと"));
  const carText = await card(p, "IT1092 車").textContent();
  check("1 決めていない物は、間から「1か月ごとに確かめる」", (await card(p, "IT1092 車").locator(".it-rel.rel-interval").textContent()) === "1か月ごとに確かめる");
  check("1 間は様子の行で繰り返さない", carText.split("1か月ごと").length === 2, carText);
  check("1 日付だけの物は「日付が来たら」", (await card(p, "IT1092 姪").locator(".it-rel.rel-dates").textContent()) === "日付が来たら");
  check("1 必要な時だけ", (await card(p, "IT1092 税理士").locator(".it-rel.rel-as-needed").textContent()) === "必要な時だけ");
  const soonRow = p.locator(".it-review.soon .it-review-row").filter({ hasText: "IT1092 おばあちゃん" });
  check("1 日付が近い物の行にも、関わり方の印が出る", (await soonRow.locator(".it-rel.rel-daily").textContent()) === "毎日関わる", grandma?.id);
  const gapRow = p.locator(".it-review.gap .it-review-row").filter({ hasText: "IT1092 古い友だち" });
  const gapSub = (await gapRow.locator(".it-sub").first().textContent()) ?? "";
  check("1 間が空いている物の行にも、関わり方の印が出る", (await gapRow.locator(".it-rel.rel-interval").textContent()) === "2週ごとに確かめる");
  check("1 間は印に出ているので、下の行で繰り返さない", gapSub.includes("30日前") && gapSub.includes("16日越え") && !gapSub.includes("2週ごと"), gapSub);
  check("1 どれも無い物は、印を出さない", (await card(p, "IT1092 鉢植え").locator(".it-rel").count()) === 0);
  check("1 カードに、どういう物が出る", (await card(p, "IT1092 車").locator(".it-what").textContent()) === "IT1092 週末に乗る軽自動車");
  check("1 印に、言い直しが付く", (await card(p, "IT1092 母").locator(".it-rel").getAttribute("title"))?.includes("意識して見る"));
  // カードの中身が、カードの右からはみ出さない(はみ出た所は箱に切られて見えなくなる)
  const cut = async (page) =>
    page.evaluate(() =>
      [...document.querySelectorAll(".it-group .it-list")].flatMap((ul) => {
        const box = ul.getBoundingClientRect();
        return [...ul.querySelectorAll(".it-row-link, .it-row-link > *, .it-meta > span")]
          .filter((el) => el.getBoundingClientRect().right > box.right + 1 || el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).textOverflow !== "ellipsis")
          .map((el) => `${el.className}: ${(el.textContent ?? "").slice(0, 20)}`);
      })
    );
  const pcCut = await cut(p);
  check("1 カードの中身が、カードの右からはみ出さない", pcCut.length === 0, pcCut.slice(0, 4).join(" | "));
  check("1 長い「今」は1行で省いて出す", (await card(p, "IT1092 長い物").locator(".it-now").evaluate((el) => getComputedStyle(el).textOverflow)) === "ellipsis");
  await p.screenshot({ path: `${SP}/it1092-list-pc.png`, fullPage: true });

  // 2. 項目の画面: 関わり方を見て、直すで決める
  await p.goto(`${B}/items/${plant.id}`);
  await p.locator(".it-glance").waitFor({ timeout: 10_000 });
  check("2 決めていない物は「決めていない」", (await p.locator(".it-glance").textContent()).includes("関わり方決めていない"));
  await p.locator('[aria-label="中身"]').getByRole("button", { name: "直す" }).click();
  await p.locator(".it-edit").getByLabel("関わり方").selectOption("daily");
  await p.locator(".it-edit").getByRole("button", { name: "保存する" }).click();
  await p.locator(".it-notice").waitFor({ timeout: 10_000 });
  const glance = (await p.locator(".it-glance").textContent()) ?? "";
  check("2 直すと、毎日関わると言い直しが出る", glance.includes("毎日関わる") && glance.includes("慣れて見落とさないよう、意識して見る"), glance.slice(0, 120));
  await p.goto(`${B}/items/${car.id}`);
  await p.locator(".it-glance").waitFor({ timeout: 10_000 });
  check("2 間から読んだ物は、そう書く", (await p.locator(".it-glance").textContent()).includes("間と日付から読みました"));

  // 3. 一覧の「項目を足す」で選べる
  await p.goto(`${B}/items`);
  await p.locator(".it-group").first().waitFor({ timeout: 15_000 });
  await p.getByRole("button", { name: "項目を足す" }).click();
  await p.locator(".it-add").getByLabel("名前").fill("IT1092 歯医者");
  await p.locator(".it-add").getByLabel("関わり方").selectOption("asNeeded");
  await p.locator(".it-add").getByRole("button", { name: "足して開く" }).click();
  await p.waitForURL(/\/items\/\d+$/, { timeout: 10_000 });
  await p.locator(".it-glance").waitFor({ timeout: 10_000 });
  check("3 足す時に選んだ関わり方が残る", (await p.locator(".it-glance").textContent()).includes("必要な時だけ"));
  await ctx.close();

  // 4. スマホ: 印とどういう物が出て、横にはみ出さない
  const m = await open({ width: 390, height: 844 }, "/items", { isMobile: true, hasTouch: true });
  await m.p.locator(".it-group").first().waitFor({ timeout: 15_000 });
  check("4 スマホの一覧で横にはみ出さない", (await wide(m.p)) <= 0, String(await wide(m.p)));
  const badge = await card(m.p, "IT1092 車").locator(".it-rel").boundingBox();
  check("4 スマホで印が画面の中", !!badge && badge.x >= 0 && badge.x + badge.width <= 390, JSON.stringify(badge));
  const what = await card(m.p, "IT1092 車").locator(".it-what").boundingBox();
  check("4 スマホで、どういう物が出る", !!what && what.height > 0 && what.x + what.width <= 390, JSON.stringify(what));
  const phoneCut = await cut(m.p);
  check("4 スマホでも、カードの中身がはみ出さない", phoneCut.length === 0, phoneCut.slice(0, 4).join(" | "));
  await m.p.screenshot({ path: `${SP}/it1092-list-phone.png`, fullPage: true });
  await m.p.goto(`${B}/items/${car.id}`);
  await m.p.locator(".it-glance").waitFor({ timeout: 10_000 });
  check("4 スマホの項目の画面で横にはみ出さない", (await wide(m.p)) <= 0, String(await wide(m.p)));
  await m.ctx.close();
} finally {
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | ").slice(0, 200));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
