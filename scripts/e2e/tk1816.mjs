import { chromium } from "playwright-core";
import Database from "better-sqlite3";
// #1816: 完了したタスクで AI とのやり取りが続く間は、完了のままにしない。scripts/e2e/run.sh から起動する
// - 「AI に送る」で送ると Todo に戻り、一覧に「完了後のやり取り」と出る。担当は変わらない
// - AI が答えると「報告待ち」になり、あなたの番に出る。「完了にする」を選ぶと、元の完了した日のまま完了に戻る
// - お礼だけなら、AI が読んだ後に完了へ戻る。自分用の覚え書きでは、動かない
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
const login = await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const BIZ = "claude-code:haruki";
const req = async (m, p, b) => {
  const r = await fetch(B + p, { method: m, headers: { Cookie: COOKIE, "content-type": "application/json", origin: B }, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const mcp = async (name, args = {}) => {
  const raw = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": BIZ, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  const res = JSON.parse(raw.split("\n").find((l) => l.startsWith("data:")).slice(5)).result;
  return res.isError ? { error: res.content[0].text } : JSON.parse(res.content[0].text);
};
const task = async (id) => (await req("GET", `/api/tasks/${id}`)).json.task;
const db = new Database(process.env.E2E_DB);
/** 3日前に完了した事にする */
const DONE_AT = new Date(Date.now() - 3 * 86_400_000).toISOString();
const DAY = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric" }).format(new Date(DONE_AT));
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  for (const v of [
    { name: "phone", phone: true, size: { width: 390, height: 844 } },
    { name: "small", phone: true, size: { width: 375, height: 667 } },
    { name: "pc", size: { width: 1440, height: 900 } },
  ]) {
    const n = v.name;
    const finished = async (title) => {
      const t = (await req("POST", "/api/tasks", { title: `TK1816 ${n} ${title}`, status: "todo", assigneeType: "human" })).json.task;
      await req("PATCH", `/api/tasks/${t.id}`, { status: "done" });
      db.prepare("UPDATE tasks SET completed_at = ? WHERE id = ?").run(DONE_AT, t.id);
      return t;
    };
    const ctx = await browser.newContext({ viewport: v.size, timezoneId: "Asia/Tokyo", ...(v.phone ? { isMobile: true, hasTouch: true } : {}) });
    await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
    await ctx.addInitScript(() => localStorage.setItem("todo:ios-hint-dismissed", "1"));
    const p = await ctx.newPage();
    p.on("pageerror", (e) => errors.push(`${n}: ${String(e)}`));
    const open = async (id) => {
      await p.goto(`${B}/tasks/${id}`);
      await p.locator(".comment-box textarea").first().waitFor({ timeout: 15_000 });
      await p.locator(".send-note").first().waitFor();
      await p.waitForTimeout(700);
    };
    const box = p.locator(".comment-box textarea").first();
    const note = async () => ((await p.locator(".send-note").first().textContent()) ?? "").trim();
    const send = async (text) => {
      await box.fill(text);
      await p.locator(".send-btn").click();
      await p.waitForFunction(() => document.querySelector(".comment-box textarea")?.value === "", null, { timeout: 10_000 }).catch(() => {});
      await p.waitForTimeout(700);
    };
    const narrow = () => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    const body = async () => (await p.locator("body").textContent()) ?? "";
    /** 一覧の行。「すべて」の一覧で見る(完了した物は出ない) */
    const row = async (t) => {
      await p.goto(`${B}/tasks`);
      await p.locator(".row-wrap").first().waitFor({ timeout: 15_000 });
      await p.waitForTimeout(800);
      const r = p.locator(".row-wrap", { hasText: t.title }).first();
      const shown = (await r.count()) > 0;
      if (shown) await r.scrollIntoViewIfNeeded();
      return { shown, text: shown ? ((await r.textContent()) ?? "") : "" };
    };

    // 1. 送ると Todo に戻り、一覧に出る
    const a = await finished("棚を直す");
    check(`${n} 1 送る前は、一覧に出ていない`, !(await row(a).then((r) => r.shown)));
    await open(a.id);
    check(`${n} 1 送る前に、完了から戻る事・完了した日は変わらない事・お礼だけの時の事を書く`, /完了から Todo に戻り/.test(await note()) && /完了した日は変わりません/.test(await note()) && /お礼だけなら/.test(await note()), await note());
    await p.locator(".send-kind").scrollIntoViewIfNeeded();
    check(`${n} 1 横にはみ出さない`, await narrow());
    await p.screenshot({ path: `${SP}/tk1816-${n}-before.png` });
    await send("色も直した?");
    let t = await task(a.id);
    check(`${n} 1 Todo に戻り、担当は自分のまま`, t.status === "todo" && t.assigneeType === "human" && !t.completedAt, JSON.stringify([t.status, t.assigneeType, t.completedAt]));
    check(`${n} 1 詳細に、完了した後のやり取りだと出て、元の完了した日を添える`, (await body()).includes(`完了した後のやり取りです。終わったら、完了にしてください(完了した日は ${DAY} のままです)`), DAY);
    await p.evaluate(() => scrollTo(0, 0));
    await p.screenshot({ path: `${SP}/tk1816-${n}-open.png` });
    let r = await row(a);
    check(`${n} 1 一覧に「完了後のやり取り」と出る`, r.shown && r.text.includes("完了後のやり取り"), r.text.slice(0, 200));
    await p.screenshot({ path: `${SP}/tk1816-${n}-list.png` });

    // 2. AI が答えると、報告待ちになる
    await mcp("start_session");
    const said = await mcp("add_comment", { id: a.id, text: "はい。白に直しました" });
    t = await task(a.id);
    check(`${n} 2 AI がコメントで答えると、報告待ちになる。担当は変わらない`, !said.error && t.status === "doing" && !!t.reportedAt && t.assigneeType === "human", said.error ?? JSON.stringify([t.status, t.reportedAt]));
    r = await row(a);
    check(`${n} 2 一覧に「報告待ち」と出る`, r.shown && r.text.includes("報告待ち") && !r.text.includes("完了後のやり取り"), r.text.slice(0, 200));
    await p.goto(`${B}/ai`);
    await p.locator(`#ai-thread-${a.id}`).or(p.locator(".ai-row, .ai-item", { hasText: a.title })).first().waitFor({ timeout: 10_000 }).catch(() => {});
    check(`${n} 2 AI の画面の、あなたの番に出る`, (await body()).includes(a.title));
    await open(a.id);
    check(`${n} 2 詳細に、答えだと出る`, (await body()).includes("からの答え。完了にするか選んでください"));

    // 3. もう一度聞くと、また AI の番になる
    await send("寸法は?");
    check(`${n} 3 答えにまた書くと、Todo に戻る`, (await task(a.id)).status === "todo" && !(await task(a.id)).reportedAt);
    await mcp("start_session");
    await mcp("add_comment", { id: a.id, text: "幅60センチです" });
    await open(a.id);
    await p.getByRole("button", { name: "完了にする", exact: true }).first().click();
    await p.waitForTimeout(1_200);
    t = await task(a.id);
    check(`${n} 3 「完了にする」で、元の完了した日のまま完了に戻る`, t.status === "done" && t.completedAt === DONE_AT && !t.talk, JSON.stringify([t.status, t.completedAt]));

    // 4. お礼だけ
    const b = await finished("板を買う");
    await open(b.id);
    await send("ありがとう");
    await mcp("start_session");
    const read = await mcp("mark_read", { id: b.id });
    t = await task(b.id);
    check(`${n} 4 お礼だけなら、AI が読んだ後に完了へ戻る`, !read.error && t.status === "done" && t.completedAt === DONE_AT, read.error ?? JSON.stringify([t.status, t.completedAt]));

    // 5. 覚え書き
    await open(b.id);
    await p.locator(".send-kind").getByRole("radio", { name: "自分用の覚え書き" }).check();
    await send("次は青にする");
    check(`${n} 5 自分用の覚え書きでは、完了のまま`, (await task(b.id)).status === "done");
    await ctx.close();
  }
  check("例外なし", errors.length === 0, errors.join(" / "));
} catch (e) {
  fail++;
  console.log("FAIL 例外", e?.stack ?? e);
} finally {
  await browser.close();
  for (const t of (await req("GET", "/api/tasks?q=TK1816")).json?.tasks ?? []) await req("PATCH", `/api/tasks/${t.id}`, { status: "archived" });
}
console.log(fail ? `${fail} FAILED` : "ALL PASS");
process.exit(fail ? 1 : 0);
