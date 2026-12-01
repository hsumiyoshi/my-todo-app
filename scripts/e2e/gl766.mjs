import { chromium } from "playwright-core";
// #766: 言葉の表。AI が案を出し(glossary_propose)、人間が画面で承認する・直して承認する・取り下げる。
// 承認した言葉は start_session に毎回届く(共通の表と自分の表だけ)。ほかの AI の表は探す時だけ。
// 人間は言葉を足す・直す・消す(取り消せる)。scripts/e2e/run.sh から起動する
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

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Tokyo" });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const cookie = (await ctx.cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
const human = async (method, path, data) => {
  const r = await fetch(`${B}${path}`, { method, headers: { Cookie: cookie, "content-type": "application/json" }, body: data ? JSON.stringify(data) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const ai = async (method, path, data) => {
  const r = await fetch(`${B}${path}`, { method, headers: { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": "claude-code:app-dev" }, body: data ? JSON.stringify(data) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};

const BIZ = "claude-code:haruki";
const DEV = "claude-code:app-dev";
try {
  // 0. 表が空の間は、start_session に言葉の表が載らない(毎回読む量を変えない)
  const empty = await mcp(DEV, "start_session", {});
  check("empty: start_session carries no glossary while the tables are empty", empty.glossary === undefined, Object.keys(empty).join(","));

  // 1. AI が案を出す。承認前は、どの AI にも定義が届かない
  const p1 = await mcp(BIZ, "glossary_propose", {
    terms: [
      { term: "GL766報告待ち", means: "AI が報告し、人間が選ぶ前のタスク", kb: "common", reason: "会社の表から移す" },
      { term: "GL766二人三脚", means: "事業AI と人間が、毎日1つずつ進める取り組み" },
    ],
  });
  check("propose: two drafts", p1.proposed?.length === 2, JSON.stringify(p1).slice(0, 160));
  const p2 = await mcp(DEV, "glossary_propose", { terms: [{ term: "GL766壊し方", means: "仮の説明", former: ["ミュータント"] }] });
  check("propose: own table of the dev AI", p2.proposed?.[0]?.kb === DEV);
  const other = await mcp(DEV, "glossary_propose", { terms: [{ term: "x", means: "y", kb: BIZ }] });
  check("propose: the dev AI cannot write into the business AI's table", /ほかの AI の表/.test(other.error ?? ""), other.error);
  const before = await mcp(DEV, "start_session", {});
  check("drafts: not delivered before approval", !before.glossary?.common && before.glossary?.myDrafts === 1, JSON.stringify(before.glossary));

  // 2. 画面: メニューの承認待ちの数・案を承認する・直して承認する
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${B}/glossary`);
  await p.locator(".gl-draft").first().waitFor({ timeout: 10_000 });
  check("menu: the sidebar shows the waiting drafts", ((await p.locator(".nav-item", { hasText: "言葉の表" }).textContent()) ?? "").includes("承認待ち 3"));
  check("drafts: three drafts are listed", (await p.locator(".gl-draft").count()) === 3);
  await p.getByRole("button", { name: "「GL766報告待ち」の案を承認する" }).click();
  // 知らせは言葉の名前まで見て待つ。「承認しました」だけだと、前の知らせ(直して承認しました・前の承認)が
  // 残っている時に2つに当たり、待ちが失敗した(全体を流した時に1度)
  await p.locator(".app-toast", { hasText: "承認しました: GL766報告待ち" }).waitFor({ timeout: 10_000 });
  await p.waitForTimeout(400);
  check("approve: the draft leaves the waiting list", (await p.locator(".gl-draft").count()) === 2);
  check("approve: the term is in the common table", (await p.locator(".gl-term", { hasText: "GL766報告待ち" }).count()) === 1);
  await p.getByRole("button", { name: "「GL766壊し方」の案を直して承認する" }).click();
  const form = p.locator(".gl-draft .gl-form");
  await form.getByLabel("指す物").fill("テストが効くかを、わざとコードを壊して確かめる記録");
  await form.getByRole("button", { name: "直して承認する" }).click();
  await p.locator(".app-toast", { hasText: "直して承認しました" }).waitFor({ timeout: 10_000 });
  await p.waitForTimeout(400);
  await p.getByRole("button", { name: /開発AI/ }).click();
  const fixed = p.locator(".gl-term", { hasText: "GL766壊し方" });
  check("edit+approve: the human's wording went in", ((await fixed.textContent()) ?? "").includes("わざとコードを壊して"), (await fixed.textContent()) ?? "");
  check("edit+approve: former name kept", ((await fixed.textContent()) ?? "").includes("ミュータント"));

  // 3. 直す案: 今と案を並べて出し、変わる欄に印を付ける
  await mcp(BIZ, "glossary_propose", { terms: [{ term: "GL766報告待ち", means: "AI が報告し、人間が選ぶ前のタスク", not_means: "人間の返事待ち", kb: "common" }] });
  await p.reload();
  const change = p.locator(".gl-draft", { hasText: "直す案" });
  await change.waitFor({ timeout: 10_000 });
  check("change: shows now and proposed side by side", (await change.locator(".gl-side").count()) === 2);
  check("change: marks the changed field", ((await change.locator(".gl-side.proposed dd.changed").first().textContent()) ?? "") === "人間の返事待ち");
  await p.screenshot({ path: `${SP}/gl766-drafts.png` });
  await change.getByRole("button", { name: "「GL766報告待ち」の案を承認する" }).click();
  await p.locator(".app-toast", { hasText: "承認しました: GL766報告待ち" }).waitFor({ timeout: 10_000 });

  // 4. 取り下げる(取り消せる)
  await p.waitForTimeout(400);
  await p.getByRole("button", { name: "「GL766二人三脚」の案を取り下げる" }).click();
  const toast = p.locator(".app-toast", { hasText: "案を取り下げました" });
  await toast.waitFor({ timeout: 10_000 });
  check("withdraw: the draft is gone", (await p.locator(".gl-draft", { hasText: "GL766二人三脚" }).count()) === 0);
  await toast.getByRole("button", { name: "取り消す" }).click();
  await p.locator(".gl-draft", { hasText: "GL766二人三脚" }).waitFor({ timeout: 10_000 });
  check("withdraw: undo brings it back", (await p.locator(".gl-draft", { hasText: "GL766二人三脚" }).count()) === 1);
  await p.getByRole("button", { name: "「GL766二人三脚」の案を承認する" }).click();
  await p.locator(".app-toast", { hasText: "承認しました: GL766二人三脚" }).waitFor({ timeout: 10_000 });
  await p.waitForTimeout(400);
  check("drafts: no waiting section once all are handled", (await p.locator(".gl-drafts").count()) === 0);

  // 5. start_session: 共通の表と自分の表だけが届く。同じ版なら中身を省く
  const s1 = await mcp(DEV, "start_session", {});
  const g = s1.glossary ?? {};
  check("session: common terms arrive", (g.common ?? []).some((l) => l.startsWith("GL766報告待ち — ") && l.includes("指さない: 人間の返事待ち")), JSON.stringify(g.common));
  check("session: own terms arrive with the name", g.own?.name === "開発AI" && g.own.terms.some((l) => l.includes("旧称: ミュータント")), JSON.stringify(g.own));
  check("session: other AI's terms do not arrive", !JSON.stringify(g).includes("GL766二人三脚"));
  const s2 = await mcp(DEV, "start_session", { glossary_version: g.version });
  check("session: same version skips the body", s2.glossary?.unchanged === true && !s2.glossary.common, JSON.stringify(s2.glossary));
  const found = await mcp(DEV, "glossary_search", { q: "二人三脚" });
  check("search (AI): finds the business AI's term", found.terms?.[0]?.kbName === "事業AI", JSON.stringify(found).slice(0, 160));

  // 6. 画面で探す: すべての表から。表の名前を添える
  await p.locator(".gl-search").fill("二人三脚");
  await p.waitForTimeout(300);
  const hit = p.locator(".gl-term", { hasText: "GL766二人三脚" });
  check("search (screen): finds a term of another table", (await hit.count()) === 1);
  check("search (screen): shows which table", ((await hit.locator(".gl-kb").textContent()) ?? "") === "事業AI");
  await p.locator(".gl-search").fill("ミュータント");
  await p.waitForTimeout(300);
  check("search (screen): finds by former name", (await p.locator(".gl-term", { hasText: "GL766壊し方" }).count()) === 1);
  await p.locator(".gl-search").fill("");

  // 7. 人間が足す・直す・消す(取り消せる)
  await p.getByRole("button", { name: "共通" }).click();
  await p.getByRole("button", { name: "＋ 言葉を足す" }).click();
  const add = p.locator(".gl-add .gl-form");
  await add.getByLabel("言葉", { exact: true }).fill("GL766あなたの番");
  await add.getByLabel("指す物").fill("人間が答える・選ぶのを待っている物");
  await add.getByRole("button", { name: "足す" }).click();
  await p.locator(".app-toast", { hasText: "言葉を足しました" }).waitFor({ timeout: 10_000 });
  await p.waitForTimeout(400);
  const mine = p.locator(".gl-term", { hasText: "GL766あなたの番" });
  check("add: the human's term is listed", (await mine.count()) === 1);
  await p.getByRole("button", { name: "「GL766あなたの番」を直す" }).click();
  await p.locator(".gl-term .gl-form").getByLabel("例(任意)").fill("AI 画面の「あなたの番」の列");
  await p.locator(".gl-term .gl-form").getByRole("button", { name: "保存する" }).click();
  await p.locator(".app-toast", { hasText: "言葉を直しました" }).waitFor({ timeout: 10_000 });
  await p.waitForTimeout(400);
  check("edit: the example is saved", ((await mine.textContent()) ?? "").includes("AI 画面の「あなたの番」の列"));
  await p.getByRole("button", { name: "「GL766あなたの番」を消す" }).click();
  const del = p.locator(".app-toast", { hasText: "言葉を消しました" });
  await del.waitFor({ timeout: 10_000 });
  await p.waitForTimeout(300);
  check("delete: gone", (await mine.count()) === 0);
  await del.getByRole("button", { name: "取り消す" }).click();
  await mine.waitFor({ timeout: 10_000 });
  check("delete: undo restores it", (await mine.count()) === 1);
  await p.screenshot({ path: `${SP}/gl766-list.png` });

  // 8. AI は承認・直す・消すができない
  const t = (await human("GET", "/api/glossary")).json.terms.find((x) => x.term === "GL766あなたの番");
  check("ai: cannot edit", (await ai("PATCH", `/api/glossary/${t.id}`, { means: "x" })).status === 403);
  const d = await mcp(DEV, "glossary_propose", { terms: [{ term: "GL766版", means: "表の中身の印" }] });
  check("ai: cannot approve its own draft", (await ai("POST", `/api/glossary/${d.proposed[0].id}/approve`, {})).status === 403);
  check("ai: can withdraw its own draft", (await mcp(DEV, "glossary_propose", { withdraw: [d.proposed[0].id] })).withdrawn === 1);

  // 9. スマホ: 横にはみ出さない。直す案は上下に並ぶ
  // 指さない物を空で渡すと、消す案になる(省くと今のまま)。消える欄は「消す」と出す
  await mcp(BIZ, "glossary_propose", { terms: [{ term: "GL766報告待ち", means: "人間が選ぶ前の報告(スマホの確かめ)", not_means: "", kb: "common" }] });
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true });
  await phone.addCookies(await ctx.cookies());
  const q = await phone.newPage();
  q.on("pageerror", (e) => errors.push(String(e)));
  await q.goto(`${B}/glossary`);
  await q.locator(".gl-draft").first().waitFor({ timeout: 10_000 });
  const overflow = await q.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check("phone: no sideways scroll", overflow <= 0, String(overflow));
  const sides = await q.locator(".gl-draft .gl-side").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().top));
  check("phone: now and proposed stack", sides.length === 2 && sides[1] > sides[0], JSON.stringify(sides));
  check("phone: a field the draft clears is marked 消す", ((await q.locator(".gl-side.proposed .gl-removed").textContent().catch(() => "")) ?? "") === "消す");
  await q.screenshot({ path: `${SP}/gl766-phone.png`, fullPage: true });
  await q.locator(".tabbar-item.status-fab").click();
  await q.waitForTimeout(400);
  const sheetItem = q.locator(".sheet-item", { hasText: "言葉の表" });
  check("phone: the menu shows the waiting count", ((await sheetItem.textContent().catch(() => "")) ?? "").includes("承認待ち 1"), (await sheetItem.textContent().catch(() => "")) ?? "");
  await phone.close();
} finally {
  // 後片付け: この台本が作った言葉を消す
  const left = (await human("GET", "/api/glossary")).json;
  const ids = [...(left?.terms ?? []), ...(left?.drafts ?? [])].filter((x) => x.term.startsWith("GL766")).map((x) => x.id);
  if (ids.length) await human("POST", "/api/glossary/delete", { ids });
}

check("no page errors", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
