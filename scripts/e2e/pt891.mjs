import { chromium } from "playwright-core";
// #891: ブックマークを、AI が作ったページの入口にする。棚ごとにカードで並べ、何のページか・いつ開くか・いまの状態・最後に直した日・
// 関係するタスクを出す。カードのどこを押しても開く。しまった物は下に畳む。スマホの幅でも横にはみ出さない。scripts/e2e/run.sh から起動する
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
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// 日本時間の今日と、10日前
const jst = (d) => new Date(Date.now() + 9 * 3600_000 - d * 86400_000).toISOString().slice(0, 10);
const TODAY = jst(0);
const OLD = jst(10);
const BIZ = "claude-code:haruki";

const plan = (await req("POST", "/api/tasks", { title: "PT891 本線の計画", status: "todo" })).json.task;
// 足した順: ロボット(本線) → 事業 → ロボット(子が足す) → 棚なし → しまう物
const main = await mcp(BIZ, "bookmark_add", {
  title: "PT891 本線の今", url: "https://claude.ai/artifact/pt891-main", note: "事業の今を1枚で見る",
  open_when: "週の頭に見る", state: "アームの注文待ち", page_updated_on: TODAY, shelf: "ロボット", task_id: String(plan.seq),
});
await wait(5);
await mcp(BIZ, "bookmark_add", { title: "PT891 決める事の一覧", url: "https://claude.ai/artifact/pt891-list", note: "かね・もの・ひと・こと", page_updated_on: OLD, shelf: "事業" });
await wait(5);
const kid = await mcp(`${BIZ}-work`, "bookmark_add", { title: "PT891 工場の手引き", url: "https://claude.ai/artifact/pt891-kojo", phase: "wip", shelf: "ロボット" });
await wait(5);
await req("POST", "/api/bookmarks", { title: "PT891 自分で貼った物", url: "https://example.com/pt891" });
await wait(5);
await mcp(BIZ, "bookmark_add", { title: "PT891 一度きりの調べ物", url: "https://claude.ai/artifact/pt891-old", phase: "shelved" });
check("0 道具で足せる(子の物も)", main.bookmark?.id > 0 && kid.bookmark?.phase === "wip", JSON.stringify(kid).slice(0, 120));
// 親は、子が足した物の状態を書き直せる
const fixed = await mcp(BIZ, "bookmark_update", { id: kid.bookmark.id, state: "見方を3つに絞った", page_updated_on: jst(1) });
check("0 親が子の物を書き直せる", fixed.bookmark?.state === "見方を3つに絞った", JSON.stringify(fixed).slice(0, 120));

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const open = async (vp) => {
  const ctx = await browser.newContext({ viewport: vp, timezoneId: "Asia/Tokyo" });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  p.on("dialog", (d) => void d.accept());
  await p.goto(B + "/bookmarks");
  await p.locator(".bm-tile").first().waitFor({ timeout: 15_000 });
  return { ctx, p };
};
const tile = (p, title) => p.locator(".bm-tile", { hasText: title });

try {
  const { ctx, p } = await open({ width: 1280, height: 900 });

  // 1. 棚: 初めて足した順。棚の無い物は「そのほか」で最後。上に棚の目次
  const shelves = await p.locator(".bm-shelf-title").allTextContents();
  check("1 棚は初めて足した順・そのほかが最後", shelves.join("|") === "ロボット 2|事業 1|そのほか 1", JSON.stringify(shelves));
  const chips = await p.locator(".bm-shelves .bm-shelf-chip").allTextContents();
  check("1 棚の目次と数", chips.join("|") === "ロボット 2|事業 1|そのほか 1", JSON.stringify(chips));
  const summary = (await p.locator(".bm-summary").textContent()) ?? "";
  check("1 上に数のまとめ", /使える\s*3/.test(summary) && /準備中\s*1/.test(summary) && /この3日で直した\s*2/.test(summary) && /しまった\s*1/.test(summary), summary);

  // 2. カード: 何のページか・いつ開くか・いまの状態・最後に直した日・だれ・関係するタスク
  const mt = (await tile(p, "PT891 本線の今").textContent()) ?? "";
  check(
    "2 カードの中身",
    ["claude.ai", "新しい", "事業の今を1枚で見る", "いつ開く週の頭に見る", "いまアームの注文待ち", "今日に直した・事業AI", `#${plan.seq} PT891 本線の計画`].every((s) => mt.includes(s)),
    mt
  );
  const kt = (await tile(p, "PT891 工場の手引き").textContent()) ?? "";
  check("2 子の物: 準備中・昨日に直した・事業AI(work)", kt.includes("準備中") && kt.includes("昨日に直した・事業AI(work)") && kt.includes("見方を3つに絞った"), kt);
  const lt = (await tile(p, "PT891 決める事の一覧").textContent()) ?? "";
  check("2 古い物には新しいの印が無く、月/日で出る", !lt.includes("新しい") && lt.includes(`${OLD.slice(5).replace("-", "/")}に直した`), lt);
  check("2 しまった物はカードに出ない", (await tile(p, "PT891 一度きりの調べ物").count()) === 0);

  // 3. カードのどこを押しても開く(説明の上でも)。下のボタンは、それぞれの物
  const hit = await tile(p, "PT891 本線の今").locator(".bm-note").evaluate((el) => {
    const r = el.getBoundingClientRect();
    const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return at?.closest("a.bm-title")?.getAttribute("href") ?? "";
  });
  check("3 説明の上を押しても、ページが開く", hit === "https://claude.ai/artifact/pt891-main", hit);
  const btnHit = await tile(p, "PT891 本線の今").getByRole("button", { name: "直す" }).evaluate((el) => {
    const r = el.getBoundingClientRect();
    return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === el;
  });
  check("3 直すのボタンは、ページの線に隠れない", btnHit);
  await tile(p, "PT891 本線の今").locator(".bm-task").click();
  const modal = p.locator(".modal-overlay").first();
  // 窓は、中身を読む前に開く。題名が出るまで待つ
  await modal.filter({ hasText: "PT891 本線の計画" }).waitFor({ timeout: 10_000 }).catch(() => {});
  check("3 関係するタスクが開く", ((await modal.textContent().catch(() => "")) ?? "").includes("PT891 本線の計画"));
  await p.keyboard.press("Escape");
  await modal.waitFor({ state: "detached", timeout: 5_000 }).catch(() => {});

  // 4. PC は横に3枚以上
  const lefts = await p.locator(".bm-grid").first().locator(".bm-tile").evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().left)));
  const cols = await p.evaluate(() => getComputedStyle(document.querySelector(".bm-grid")).gridTemplateColumns.split(" ").length);
  check("4 PC は横に3枚以上並ぶ", cols >= 3 && new Set(lefts).size === lefts.length, `${cols} ${JSON.stringify(lefts)}`);
  await p.screenshot({ path: `${SP}/pt891-pc.png`, fullPage: true });

  // 5. しまう → 下の「しまったページ」に入る。出すで戻る
  await tile(p, "PT891 決める事の一覧").getByRole("button", { name: "しまう" }).click();
  await p.locator(".bm-notice", { hasText: "しまいました" }).waitFor({ timeout: 10_000 });
  await p.waitForFunction(() => ![...document.querySelectorAll(".bm-tile")].some((el) => el.textContent.includes("PT891 決める事の一覧")), null, { timeout: 5_000 }).catch(() => {});
  const s1 = await p.locator(".bm-shelf-title").allTextContents();
  check("5 しまうとカードから消え、棚も減る", (await tile(p, "PT891 決める事の一覧").count()) === 0 && s1.join("|") === "ロボット 2|そのほか 1", JSON.stringify(s1));
  const sum = p.locator(".bm-shelved summary");
  check("5 しまったページは2件", ((await sum.textContent()) ?? "").includes("しまったページ 2件"));
  await sum.click();
  await p.locator(".bm-shelved .bm-item", { hasText: "PT891 決める事の一覧" }).getByRole("button", { name: "出す" }).click();
  await tile(p, "PT891 決める事の一覧").waitFor({ timeout: 10_000 }).catch(() => {});
  check("5 出すでカードに戻る", (await tile(p, "PT891 決める事の一覧").count()) === 1);

  // 6. 直す: 人間は、いまの状態・状態・最後に直した日・関係するタスクも直せる
  await tile(p, "PT891 自分で貼った物").getByRole("button", { name: "直す" }).click();
  const form = p.locator(".bm-tile.editing .bm-form");
  await form.getByPlaceholder("例: 提案の前に見返す").fill("PT891 月末に見る");
  await form.getByPlaceholder("例: ロボット").fill("事業");
  await form.getByPlaceholder("例: 見学の記録を 11/28 から足す").fill("PT891 二つ目を足した");
  await form.locator("select").selectOption("wip");
  await form.locator('input[type="date"]').fill(TODAY);
  await form.getByPlaceholder("例: 880").fill(String(plan.seq));
  await form.getByRole("button", { name: "直す" }).click();
  // 欄は、一覧を読み直す前に閉じる。直した字が出るまで待ってから数える(重い時に、前の一覧を数えて落ちた)
  await tile(p, "PT891 自分で貼った物").filter({ hasText: "PT891 二つ目を足した" }).waitFor({ timeout: 10_000 }).catch(() => {});
  const et = (await tile(p, "PT891 自分で貼った物").textContent()) ?? "";
  check("6 直した欄がカードに出る", ["いつ開くPT891 月末に見る", "いまPT891 二つ目を足した", "準備中", "今日に直した・自分", `#${plan.seq}`].every((s) => et.includes(s)), et);
  const s2 = await p.locator(".bm-shelf-title").allTextContents();
  check("6 棚を付けると、その棚に移る", s2.join("|") === "ロボット 2|事業 2", JSON.stringify(s2));
  await ctx.close();

  // 7. スマホ: 1列。横にはみ出さない。カードの幅は画面に合う
  const m = await open({ width: 390, height: 844 });
  const wide = await m.p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check("7 スマホで横にはみ出さない", wide <= 0, String(wide));
  const widths = await m.p.locator(".bm-tile").evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().width)));
  check("7 スマホは1列", widths.length >= 3 && widths.every((w) => w >= 300 && w <= 390), JSON.stringify(widths));
  // 棚の目次から、その棚へ飛べる
  const shelfTop = () => m.p.locator(".bm-shelf-title", { hasText: /^事業\s/ }).evaluate((el) => Math.round(el.closest(".bm-shelf").getBoundingClientRect().top));
  const before = await shelfTop();
  await m.p.locator(".bm-shelves .bm-shelf-chip", { hasText: "事業" }).click();
  await m.p.waitForTimeout(400);
  const top = await shelfTop();
  // 最後の棚は、ページの終わりで止まるので一番上までは来ない。画面の中に入れば良い
  check("7 棚の目次で、その棚へ飛ぶ", before - top > 200 && top >= 0 && top < 844 - 200, `${before} → ${top}`);
  await m.p.evaluate(() => window.scrollTo(0, 0));
  await m.p.screenshot({ path: `${SP}/pt891-phone.png`, fullPage: true });
  await m.ctx.close();
} finally {
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | ").slice(0, 200));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
