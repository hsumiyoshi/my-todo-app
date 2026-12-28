import { chromium } from "playwright-core";
// #1777: 人間の担当のタスクに書いたコメントを、AI に届ける。scripts/e2e/run.sh から起動する
// - 手順に「コメントに書く」とあるタスクは、初めから「届ける」に印が付く。送ると、その AI の一覧(start_session)に出る
// - 印を外して送ると、覚え書きになり、どの AI の一覧にも出ない。送る前に、どちらになるかを書く
// - 送った後、コメントに「◯◯ あて」と出る。担当と状態は変わらない
// - AI の担当・結び付いた AI のいないタスクには、欄を出さない
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => {
  if (!ok) fail++;
  console.log(ok ? "PASS" : "FAIL", n, info);
};
const errors = [];
const login = await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const req = async (m, p, b, ai) => {
  const headers = ai ? { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": ai } : { Cookie: COOKIE, "content-type": "application/json", origin: B };
  const r = await fetch(B + p, { method: m, headers, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const AI = "claude-code:haruki";
const STEPS = ["このタスクのコメントに `始める` と書く(AI が案内を返す)", "案内の通りに動かす"];
const add = async (title, extra = {}, ai = AI) => (await req("POST", "/api/tasks", { title, status: "todo", assigneeType: "human", ...extra }, ai)).json.task;
/** その AI の、返信待ちの欄にあるか */
const inbox = async (id) => {
  const raw = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": AI, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "start_session", arguments: { peek: true } } }),
  }).then((r) => r.text());
  const line = raw.split("\n").find((l) => l.startsWith("data:"));
  return (JSON.parse(JSON.parse(line.slice(5)).result.content[0].text).needsResponse ?? []).find((x) => x.task.id === id);
};
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  for (const [name, viewport] of [["pc", { width: 1280, height: 900 }], ["phone", { width: 390, height: 844 }]]) {
    const t = await add(`CR1777 ${name} 練習を始める`, { steps: STEPS });
    const plain = await add(`CR1777 ${name} 棚を直す`, { steps: ["道具を出す"] });
    const own = await add(`CR1777 ${name} 自分だけの用事`, {}, null);
    const byAi = await add(`CR1777 ${name} AI の仕事`, { assigneeType: "ai", assigneeId: AI }, null);
    const ctx = await browser.newContext({ viewport, timezoneId: "Asia/Tokyo", deviceScaleFactor: 2, ...(name === "phone" ? { isMobile: true, hasTouch: true } : {}) });
    await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
    const p = await ctx.newPage();
    p.on("pageerror", (e) => errors.push(`${name}: ${String(e)}`));
    const open = async (id) => {
      await p.goto(`${B}/tasks/${id}`);
      await p.locator(".comment-box textarea").first().waitFor({ timeout: 15_000 });
      await p.waitForTimeout(700);
    };
    const reach = p.locator(".comment-reach");
    const box = p.locator(".comment-box textarea").first();
    const send = async (text) => {
      const before = await p.locator(".comment-time").count();
      await box.fill(text);
      await p.locator(".comment-actions").getByRole("button", { name: "コメント", exact: true }).click();
      await p.waitForFunction((n) => document.querySelectorAll(".comment-time").length > n, before, { timeout: 10_000 }).catch(() => {});
      await p.waitForTimeout(400);
    };
    const words = async () => ((await reach.textContent().catch(() => "")) ?? "").replace(/\s+/g, " ").trim();

    // 1. 手順が「コメントに書く」と頼んでいる: 初めから届ける
    await open(t.id);
    check(`${name} 1 「事業AI」に届ける、に初めから印`, (await reach.locator("input").isChecked()) && (await words()).includes("「事業AI」に届ける") && (await words()).includes("担当は、あなたのまま変わりません"), await words());
    const boxes = await p.evaluate(() => ({ r: document.querySelector(".comment-reach").getBoundingClientRect().right, over: document.documentElement.scrollWidth - document.documentElement.clientWidth }));
    check(`${name} 1 画面の中に収まる`, boxes.r <= viewport.width + 0.5 && boxes.over <= 0, JSON.stringify(boxes));
    await reach.scrollIntoViewIfNeeded();
    await p.screenshot({ path: `${SP}/cr1777-${name}.png` });
    await send("始める");
    const got = await inbox(t.id);
    check(`${name} 1 AI の一覧に出る。担当は変えない案内つき`, !!got && got.sentByHuman === true && /状態と担当は変えません/.test(got.hint ?? ""), JSON.stringify(got)?.slice(0, 300));
    check(`${name} 1 コメントに「事業AI あて」`, (await p.locator(".comment-to").allTextContents()).some((s) => s.trim() === "事業AI あて"));
    const now = (await req("GET", `/api/tasks/${t.id}`)).json.task;
    check(`${name} 1 担当と状態は変わらない`, now.assigneeType === "human" && now.status === "todo", JSON.stringify([now.assigneeType, now.status]));

    // 2. 手順が頼んでいない: 初めは覚え書き。そう書いてある。印を付ければ届く
    await open(plain.id);
    check(`${name} 2 初めは印なし。覚え書きになると書く`, !(await reach.locator("input").isChecked()) && (await words()).includes("AI には届きません"), await words());
    await send("板は2枚");
    check(`${name} 2 覚え書きは、AI の一覧に出ない`, !(await inbox(plain.id)));
    check(`${name} 2 覚え書きに「あて」は付かない`, (await p.locator(".comment-to").count()) === 0);
    await reach.locator("input").check();
    await send("板の値段を調べて");
    check(`${name} 2 印を付けて送ると、一覧に出る`, !!(await inbox(plain.id)));
    check(`${name} 2 続けて書く時は、前に届けたので印が付いたまま`, await reach.locator("input").isChecked());

    // 3. 欄を出さない物
    await open(own.id);
    check(`${name} 3 結び付いた AI のいないタスクには、出さない`, (await reach.count()) === 0);
    await open(byAi.id);
    check(`${name} 3 AI の担当のタスクには、出さない(いつも届く)`, (await reach.count()) === 0);
    await ctx.close();
  }
} catch (e) {
  fail++;
  console.log("FAIL 例外", e?.message ?? e);
} finally {
  await browser.close();
  const all = (await req("GET", "/api/tasks?q=CR1777")).json?.tasks ?? [];
  for (const t of all) await req("PATCH", `/api/tasks/${t.id}`, { status: "archived" });
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | "));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
