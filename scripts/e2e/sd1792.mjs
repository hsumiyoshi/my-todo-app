import { chromium } from "playwright-core";
// #1792: コメントの送り方を「AI に送る」と「自分用の覚え書き」の2つにまとめる。scripts/e2e/run.sh から起動する
// - どのタスクでも、欄の形とボタンは同じ。どう届くかは、下の1行だけが変わる
// - 送ると、送り先の AI の一覧(start_session)に出る。担当は変わらない。AI が始めた時に変わり、1回で自分に戻せる
// - 完了したタスクは、送ると Todo に戻って届く(#1816)。担当は、AI が始めた時に変わる。繰り返しは、次の回に届く
// - 覚え書きは、どの AI の一覧にも出ない。質問の答えにも、報告への返事にもならない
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
const BIZ = "claude-code:haruki";
const DEV = "claude-code:app-dev";
const mcp = async (ai, name, args = {}) => {
  const raw = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": ai, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  const res = JSON.parse(raw.split("\n").find((l) => l.startsWith("data:")).slice(5)).result;
  return res.isError ? { error: res.content[0].text } : JSON.parse(res.content[0].text);
};
const REPORT = "何の話か: SD1792 の作業を終えました。\n\nあなたの分は、ありません";
const add = async (title, extra = {}, ai) => (await req("POST", "/api/tasks", { title, status: "todo", assigneeType: "human", ...extra }, ai)).json.task;
const server = async (id) => (await req("GET", `/api/tasks/${id}`)).json;
/** その AI の、返信待ちの欄にあるか */
const inbox = async (id, ai = BIZ) => ((await mcp(ai, "start_session", { peek: true })).needsResponse ?? []).find((x) => x.task.id === id);
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  for (const [name, viewport] of [["pc", { width: 1280, height: 900 }], ["phone", { width: 390, height: 844 }]]) {
    const own = await add(`SD1792 ${name} 棚を直す`);
    const steps = await add(`SD1792 ${name} 板を買う`, { steps: ["店へ行く"] }, BIZ);
    const byDev = await add(`SD1792 ${name} 色を選ぶ`, { assigneeType: "ai", assigneeId: DEV });
    const fin = await add(`SD1792 ${name} 終えた用事`);
    await req("PATCH", `/api/tasks/${fin.id}`, { status: "done" });
    const week = await add(`SD1792 ${name} 毎週の掃除`, { recur: "week", scheduledDate: new Date().toISOString().slice(0, 10) });
    await req("PATCH", `/api/tasks/${week.id}`, { status: "done" });
    const asked = await add(`SD1792 ${name} 寸法を決める`, { assigneeType: "ai", assigneeId: BIZ });
    await mcp(BIZ, "ask_human", { purpose: "棚を直すため", task_id: asked.id, question: "幅はどちらですか", options: ["60", "90"] });
    const reported = await add(`SD1792 ${name} 見積もり`, { assigneeType: "ai", assigneeId: BIZ });
    await req("PATCH", `/api/tasks/${reported.id}`, { status: "doing" }, BIZ);
    await req("PATCH", `/api/tasks/${reported.id}`, { status: "done", report: REPORT }, BIZ);

    const ctx = await browser.newContext({ viewport, timezoneId: "Asia/Tokyo", ...(name === "phone" ? { isMobile: true, hasTouch: true } : {}) });
    await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
    const p = await ctx.newPage();
    p.on("pageerror", (e) => errors.push(`${name}: ${String(e)}`));
    const open = async (id) => {
      await p.goto(`${B}/tasks/${id}`);
      await p.locator(".comment-box textarea").first().waitFor({ timeout: 15_000 });
      // 送り先は、サーバーの値が届いてから決まる
      await p.locator(".send-note").first().waitFor();
      await p.waitForTimeout(700);
    };
    const box = p.locator(".comment-box textarea").first();
    const note = async () => ((await p.locator(".send-note").first().textContent()) ?? "").trim();
    const btn = p.locator(".send-btn");
    const to = p.locator(".send-to select");
    const radio = (label) => p.locator(".send-kind").getByRole("radio", { name: label });
    const memoOf = async () => (await p.locator(".comment-card.memo").allTextContents()).join("|");
    const toast = (text) => p.locator(".app-toast", { hasText: text }).last().waitFor({ timeout: 8_000 }).then(() => true, () => false);
    const send = async (text) => {
      await box.fill(text);
      await btn.click();
      await p.waitForFunction(() => document.querySelector(".comment-box textarea")?.value === "", null, { timeout: 10_000 }).catch(() => {});
      await p.waitForTimeout(600);
    };

    // 0. どのタスクでも、同じ2つと、同じボタン
    const shapes = [];
    for (const t of [own, steps, byDev, fin, week, asked, reported]) {
      await open(t.id);
      shapes.push([(await p.locator(".send-kind label").allTextContents()).map((s) => s.trim()).join("/"), (await btn.textContent()).trim(), await radio("AI に送る").isChecked(), await p.locator(".comment-actions button").count()].join(","));
    }
    check(`${name} 0 7つの様子で、欄とボタンの形が同じ`, new Set(shapes).size === 1 && shapes[0].startsWith("AI に送る/自分用の覚え書き,送る,true"), JSON.stringify([...new Set(shapes)]));

    // 1. 自分の担当: 送っても担当は変わらない。AI が始めると変わり、1回で戻せる
    await open(own.id);
    check(`${name} 1 始めた時だけ担当が変わる、と先に書く`, /作業を始めた時だけ、担当が事業AIに変わります/.test(await note()), await note());
    const fit = await p.evaluate(() => {
      const r = [...document.querySelectorAll(".send-kind label, .send-to select, .send-note, .send-btn")].map((e) => e.getBoundingClientRect());
      return { right: Math.max(...r.map((x) => x.right)), h: Math.min(...[...document.querySelectorAll(".send-kind label, .send-btn")].map((e) => e.getBoundingClientRect().height)), over: document.documentElement.scrollWidth - document.documentElement.clientWidth };
    });
    check(`${name} 1 画面の中に収まる(スマホは押す所が44px以上)`, fit.right <= viewport.width + 0.5 && fit.over <= 0 && (name === "pc" || fit.h >= 43.5), JSON.stringify(fit));
    await p.locator(".send-kind").scrollIntoViewIfNeeded();
    await p.screenshot({ path: `${SP}/sd1792-${name}.png` });
    await send("寸法を調べて");
    check(`${name} 1 「事業AI」に送りました、と知らせる`, await toast("「事業AI」に送りました"));
    const got = await inbox(own.id);
    check(`${name} 1 事業AI の一覧に出る。始めると担当が変わる、の案内つき`, got?.sentByHuman === true && got?.onClaim === "take", JSON.stringify(got)?.slice(0, 300));
    check(`${name} 1 開発AI の一覧には出ない`, !(await inbox(own.id, DEV)));
    let t = (await server(own.id)).task;
    check(`${name} 1 担当と状態は変わらない`, t.assigneeType === "human" && t.status === "todo", JSON.stringify([t.assigneeType, t.status]));
    check(`${name} 1 「事業AI あて」と「返事待ち」が付く`, ((await p.locator(".comment-to").first().textContent()) ?? "").trim() === "事業AI あて" && (await p.locator(".reply-wait", { hasText: "事業AIの返事待ち" }).count()) === 1);
    // AI は、一覧で文を読んでから始める(読まずに返すと、1回目は断る。#879)
    await mcp(BIZ, "start_session");
    await mcp(BIZ, "claim_task", { task_id: own.id });
    const reply = await mcp(BIZ, "add_comment", { id: own.id, text: "調べ始めました" });
    check(`${name} 1 AI が返せる`, !reply.error, reply.error ?? "");
    await open(own.id);
    t = (await server(own.id)).task;
    check(`${name} 1 AI が始めると、担当がその AI に変わる`, t.assigneeType === "ai" && t.assigneeId === BIZ, JSON.stringify([t.assigneeType, t.assigneeId]));
    check(`${name} 1 返すと「返事待ち」は消える`, (await p.locator(".reply-wait").count()) === 0);
    await p.locator(".take-back-btn").click();
    await p.waitForTimeout(1500);
    t = (await server(own.id)).task;
    check(`${name} 1 「自分の担当に戻す」1回で、自分に戻る`, t.assigneeType === "human" && !t.claimedBy, JSON.stringify([t.assigneeType, t.claimedBy]));

    // 2. 手順のある自分のタスク: 担当は、ずっと自分のまま
    await open(steps.id);
    check(`${name} 2 担当はずっとあなたのまま、と書く`, /担当は、ずっとあなたのまま/.test(await note()), await note());
    await send("店の場所を教えて");
    await mcp(BIZ, "claim_task", { task_id: steps.id });
    check(`${name} 2 AI が着手しても、担当は自分のまま`, (await server(steps.id)).task.assigneeType === "human");

    // 3. ほかの AI の担当: 送り先を選び直すと、その AI だけに届く
    await open(byDev.id);
    check(`${name} 3 初めの送り先は、担当の開発AI`, (await to.inputValue()) === DEV && /今の作業に入れます/.test(await note()), await note());
    await to.selectOption(BIZ);
    check(`${name} 3 選び直すと、担当は開発AI のまま、と書く`, /担当は、開発AIのまま/.test(await note()), await note());
    await send("店の番号を教えて");
    check(`${name} 3 事業AI に届き、開発AI の一覧には出ない`, !!(await inbox(byDev.id)) && !(await inbox(byDev.id, DEV)));

    // 4. 完了したタスク: 送ると Todo に戻って届く(#1816。やり取りの全部は tk1816)。始めると、担当が AI に変わる
    await open(fin.id);
    check(`${name} 4 完了から Todo に戻る、と書く`, /完了から Todo に戻り、事業AIが読んで答えます/.test(await note()), await note());
    await send("色も直して");
    t = (await server(fin.id)).task;
    check(`${name} 4 Todo に戻って、事業AI に届く。担当は変わらない`, t.status === "todo" && t.assigneeType === "human" && (await inbox(fin.id))?.onClaim === "reopen", JSON.stringify([t.status, t.assigneeType]));
    await mcp(BIZ, "claim_task", { task_id: fin.id });
    t = (await server(fin.id)).task;
    check(`${name} 4 始めると、AI の担当になる`, t.status === "todo" && t.assigneeId === BIZ, JSON.stringify([t.status, t.assigneeId]));

    // 5. 完了した繰り返し: 次の回に届く
    await open(week.id);
    check(`${name} 5 次の回に届く、と書く`, /次の回に届きます/.test(await note()), await note());
    await send("次は窓も");
    check(`${name} 5 次の回に送った、と知らせる`, await toast("次の回("));
    const next = (await req("GET", `/api/tasks?q=${encodeURIComponent(week.title)}`)).json.tasks.find((x) => x.id !== week.id && x.status !== "done");
    check(`${name} 5 次の回が、事業AI の一覧に出る。この回は完了のまま`, !!next && !!(await inbox(next.id)) && (await server(week.id)).task.status === "done", String(next?.seq));

    // 6. 覚え書き: 質問の答えにも、報告への返事にもならない
    for (const [k, t0, still] of [["質問", asked, "waiting"], ["報告待ち", reported, "doing"], ["開発AI の担当", byDev, "todo"]]) {
      await open(t0.id);
      if (k === "質問") check(`${name} 6 質問への答えは、取り消せない、と書く`, /質問への答えとして届きます。送った後は、取り消せません/.test(await note()), await note());
      if (k === "報告待ち") check(`${name} 6 報告への返事として届く、と書く`, /報告への返事として届き/.test(await note()), await note());
      await radio("自分用の覚え書き").check();
      check(`${name} 6 ${k}: AI は呼ばない、と書き、ボタンが変わる`, /^自分用の覚え書きです。AI は呼びません/.test(await note()) && (await btn.textContent()).trim() === "覚え書きを残す" && (await to.count()) === 0, await note());
      const before = (await server(t0.id)).task;
      await send("鍵は引き出しの中");
      const after = (await server(t0.id)).task;
      check(`${name} 6 ${k}: 状態も担当も変わらず、どの AI の一覧にも出ない`, after.status === still && after.assigneeId === before.assigneeId && !!after.reportedAt === !!before.reportedAt && !JSON.stringify(await mcp(BIZ, "start_session", { peek: true })).includes("引き出し") && !JSON.stringify(await mcp(DEV, "start_session", { peek: true })).includes("引き出し"), JSON.stringify([after.status, after.assigneeId]));
      check(`${name} 6 ${k}: 覚え書きの印が付く。次は「AI に送る」に戻る`, (await memoOf()).includes("鍵は引き出しの中") && (await memoOf()).includes("自分用の覚え書き") && (await radio("AI に送る").isChecked()));
    }
    await p.locator(".comment-card.memo").first().scrollIntoViewIfNeeded();
    await p.screenshot({ path: `${SP}/sd1792-${name}-memo.png` });

    // 7. 「読みました」: 返事待ちが消え、返事の吹き出しにはならない
    await open(byDev.id);
    await send("ありがとう");
    await mcp(DEV, "start_session");
    const read = await mcp(DEV, "mark_read", { id: byDev.id });
    await open(byDev.id);
    check(`${name} 7 「開発AIが読みました」の1行が出る`, !read.error && ((await p.locator(".read-mark").first().textContent()) ?? "").includes("開発AIが読みました"), JSON.stringify(read).slice(0, 200));
    await ctx.close();
  }

  // 8. 背の低いスマホ: 秘書の丸いボタンが「送る」に重なっても、押した事になる。下まで送れば、重ならない
  {
    const low = await add("SD1792 low 小さい画面", {}, BIZ);
    const ctx = await browser.newContext({ viewport: { width: 375, height: 667 }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true });
    await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
    const p = await ctx.newPage();
    p.on("pageerror", (e) => errors.push(`low: ${String(e)}`));
    await p.goto(`${B}/tasks/${low.id}`);
    const box = p.locator(".comment-box textarea").first();
    await box.waitFor({ timeout: 15_000 });
    await p.locator(".chat-fab").waitFor();
    await p.waitForTimeout(700);
    await box.fill("小さい画面から");
    const fab = p.locator(".chat-fab");
    check("low 8 書いている間は、丸いボタンを隠す", !(await fab.isVisible()));
    // 「送る」の真ん中を、丸いボタンの真ん中に重ねてから押す
    const at = await p.evaluate(() => {
      const f = document.querySelector(".chat-fab").getBoundingClientRect();
      const b = document.querySelector(".send-btn").getBoundingClientRect();
      window.scrollBy(0, b.top + b.height / 2 - (f.top + f.height / 2));
      const n = document.querySelector(".send-btn").getBoundingClientRect();
      return { x: n.left + n.width / 2, y: n.top + n.height / 2, off: Math.round(n.top + n.height / 2 - (f.top + f.height / 2)) };
    });
    await p.waitForTimeout(200);
    await p.mouse.move(at.x, at.y);
    await p.mouse.down();
    await p.waitForTimeout(80);
    await p.mouse.up();
    await p.waitForTimeout(1500);
    const sent = (await server(low.id)).activity.filter((a) => a.action === "comment" && a.actor === "human").length;
    check("low 8 丸いボタンと重なる所でも、「送る」が効く", sent === 1, JSON.stringify([sent, at.off]));
    check("low 8 送り終えると、丸いボタンが戻る", await fab.isVisible());
    const under = await p.evaluate(() => {
      window.scrollTo(0, document.documentElement.scrollHeight);
      const n = document.querySelector(".send-btn").getBoundingClientRect();
      const f = document.querySelector(".chat-fab").getBoundingClientRect();
      return { hit: !(n.bottom <= f.top || n.right <= f.left), btn: Math.round(n.bottom), fab: Math.round(f.top) };
    });
    check("low 8 下まで送ると、「送る」と丸いボタンが重ならない", !under.hit, JSON.stringify(under));
    await ctx.close();
  }
} catch (e) {
  fail++;
  console.log("FAIL 例外", e?.stack ?? e);
} finally {
  await browser.close();
  const all = (await req("GET", "/api/tasks?q=SD1792")).json?.tasks ?? [];
  for (const t of all) await req("PATCH", `/api/tasks/${t.id}`, { status: "archived" });
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | "));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
