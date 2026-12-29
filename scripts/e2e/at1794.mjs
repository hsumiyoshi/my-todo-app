import http from "node:http";
import { chromium } from "playwright-core";
// #1794 の3つ目: AI の画面の依頼・返信・答え・続けて依頼と、秘書の窓に、ファイルを添える。scripts/e2e/run.sh から起動する
// - 依頼に zip を添えると、タスクの説明の下に札が出て、担当の AI が受け取れる
// - 返信・答え・続けて依頼は、文が無くても送れる。送っている間は、書き足せず、閉じられない
// - 送っている間に別の画面へ移って戻っても、もう一度送れない。終わると書きかけが消える
// - 届いた後に返事だけが切れても、押し直しても、同じ物は2つにならない。直した分を、届いたように見せない
// - 秘書の窓は PDF と文字だけ。中身が Claude API に届き、札を押すとタスクに写る。動画は、選んだ時に断る
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const MOCK_PORT = Number(process.env.CLAUDE_MOCK_PORT ?? 4027);
const KEY = "sk-ant-api03-e2e-good-key-000000000000";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => {
  if (!ok) fail++;
  console.log(ok ? "PASS" : "FAIL", n, info);
};
const errors = [];

// ---- 偽の Claude API ----
const requests = [];
let tokens = 1200;
let who = "";
let wait = null;
const mock = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  let raw = "";
  for await (const c of req) raw += c;
  const json = (status, body) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  if (u.pathname.startsWith("/v1/models/")) return json(200, { type: "model", id: "claude-opus-5-6", display_name: "x", created_at: "2026-11-01T00:00:00Z" });
  if (u.pathname === "/v1/messages/count_tokens") {
    if (wait) await wait;
    return json(200, { input_tokens: tokens });
  }
  if (u.pathname !== "/v1/messages") return json(404, {});
  const body = JSON.parse(raw);
  requests.push(body);
  const content = body.messages.filter((m) => m.role === "user").at(-1).content;
  const doc = content.some((b) => b.type === "document");
  const blocks = doc
    ? [
        { type: "text", text: "申し込み用紙ですね。" },
        { type: "tool_use", id: `toolu_${requests.length}`, name: "propose_task", input: { title: `AT1794 ${who} 用紙を出す`, description: "用紙の締切までに出す", assignee: "human", with_attachments: true } },
      ]
    : [{ type: "text", text: "札を出しました。" }];
  res.writeHead(200, { "content-type": "text/event-stream" });
  const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  ev("message_start", { message: { id: `msg_${requests.length}`, type: "message", role: "assistant", model: "claude-opus-5-6", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1800, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } });
  blocks.forEach((b, i) => {
    ev("content_block_start", { index: i, content_block: b.type === "text" ? { type: "text", text: "" } : { type: "tool_use", id: b.id, name: b.name, input: {} } });
    ev("content_block_delta", { index: i, delta: b.type === "text" ? { type: "text_delta", text: b.text } : { type: "input_json_delta", partial_json: JSON.stringify(b.input) } });
    ev("content_block_stop", { index: i });
  });
  ev("message_delta", { delta: { stop_reason: doc ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 30 } });
  ev("message_stop", {});
  res.end();
});
await new Promise((ok) => mock.listen(MOCK_PORT, "127.0.0.1", ok));

const login = await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const req = async (m, p, b, ai) => {
  const head = ai ? { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": ai } : { Cookie: COOKIE, origin: B };
  const r = await fetch(B + p, { method: m, headers: { ...head, "content-type": "application/json" }, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const AI = "claude-code:at1794";
const mcp = async (name, args) => {
  const raw = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": AI, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  return JSON.parse(raw.split("\n").find((l) => l.startsWith("data:")).slice(5)).result.content;
};
/** タスクに付いたファイルの名前(画面が読むのと同じ口) */
const names = async (id) => ((await req("GET", `/api/tasks/${id}`)).json?.files ?? []).map((f) => f.name);
const file = (name, buffer, mimeType = "") => ({ name, mimeType, buffer: Buffer.from(buffer) });

/** 中が1つだけの、縮めない zip */
function zip(n, body) {
  const name = Buffer.from(n);
  const l = Buffer.alloc(30);
  l.writeUInt32LE(0x04034b50, 0);
  l.writeUInt16LE(0x800, 6);
  l.writeUInt32LE(body.length, 18);
  l.writeUInt32LE(body.length, 22);
  l.writeUInt16LE(name.length, 26);
  const c = Buffer.alloc(46);
  c.writeUInt32LE(0x02014b50, 0);
  c.writeUInt16LE(0x800, 8);
  c.writeUInt32LE(body.length, 20);
  c.writeUInt32LE(body.length, 24);
  c.writeUInt16LE(name.length, 28);
  const e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0);
  e.writeUInt16LE(1, 10);
  e.writeUInt32LE(c.length + name.length, 12);
  e.writeUInt32LE(l.length + name.length + body.length, 16);
  return Buffer.concat([l, name, body, c, name, e]);
}
const ZIP = zip("寸法.txt", Buffer.from("幅60"));
const PDF = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n");

const REPORT = (n) => `## 何の話か\n\n棚の話です。${n}\n\n## あなたの分\n\nあなたの分は、ありません`;
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  for (const name of ["pc", "phone"]) {
    who = name;
    const make = async (title) => (await req("POST", "/api/tasks", { title: `AT1794 ${name} ${title}`, status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;
    const [work, reported, quiz] = [await make("棚を測る"), await make("棚を塗る"), await make("棚の色")];
    await req("POST", `/api/tasks/${work.id}/comments`, { text: "測り始めました" }, AI);
    for (const t of [reported, quiz]) await mcp("claim_task", { task_id: t.id });
    await mcp("complete_task", { id: reported.id, report: REPORT(name), purpose: "棚を使えるようにする" });
    await mcp("ask_human", { task_id: quiz.id, question: `## 何の話か\n\n棚の色の話です。\n\n## あなたの分\n\n色を選んでください\n\n- 背景: 塗る前に決める\n- 決めないと: 塗れない`, options: ["白", "木の色"], purpose: "棚を使えるようにする", recommended: "白", recommended_reason: "部屋に合う" });

    const phone = name === "phone";
    const ctx = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, timezoneId: "Asia/Tokyo", ...(phone ? { isMobile: true, hasTouch: true } : {}) });
    await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
    await ctx.addInitScript(() => {
      try {
        localStorage.setItem("todo:ios-hint-dismissed", "1");
      } catch {
        // PDF を開く枠の中では、端末の覚え書きを使えない
      }
    });
    const p = await ctx.newPage();
    p.on("pageerror", (e) => errors.push(`${name}: ${String(e)}`));
    await p.goto(`${B}/ai?task=${work.id}`);
    const col = p.locator(`section.ai-col:has(#ai-thread-${work.id})`);
    await col.waitFor({ timeout: 15_000 });
    const picker = (box) => box.locator("input[type=file][accept*='.csv']");
    const chip = (box, n) => box.locator(".file-chip", { hasText: n });
    const toast = (s) => p.locator(".app-toast", { hasText: s });

    // 1. 頼む欄。書く前から「ファイル」があり、選ぶと欄が開く
    const ask = col.locator(".ai-ask").first();
    const small = ask.locator(".file-pick-btn.compact");
    const sb = await small.boundingBox();
    check(`${name} 1 たたんだ欄にも、押せる大きさの「ファイル」がある`, !!sb && sb.width >= 40 && sb.height >= 40, JSON.stringify(sb));
    await picker(ask).setInputFiles([file("図面.zip", ZIP, "application/zip")]);
    await chip(ask, "図面.zip").waitFor({ timeout: 5_000 });
    const frame = await ask.boundingBox();
    check(`${name} 1 選ぶと欄が開き、名前が並ぶ。横にはみ出さない`, (await ask.getAttribute("class")).includes("open") && !!frame && frame.x >= 0 && frame.x + frame.width <= (phone ? 390 : 1440) && (await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)));
    const send = ask.locator("button.primary");
    check(`${name} 1 題名が無いと、頼めない`, await send.isDisabled());
    await ask.locator("textarea").fill(`AT1794 ${name} 図面どおりに切る\n幅を合わせて`);
    await p.screenshot({ path: `${SP}/at1794-${name}-ask.png` });
    await send.click();
    await toast("に頼みました").first().waitFor({ timeout: 15_000 }).catch(() => {});
    check(`${name} 1 知らせに、添えた数が出る`, ((await toast("に頼みました").first().textContent().catch(() => "")) ?? "").includes("ファイル 1個を添えた"));
    const asked = (await req("GET", "/api/tasks?q=" + encodeURIComponent(`AT1794 ${name} 図面どおり`))).json.tasks[0];
    check(`${name} 1 タスクに付き、説明に AI への案内が残る`, String(await names(asked.id)) === "図面.zip" && asked.description.endsWith("📎 ファイル 1個を添えました(get_files で from=1 から読む): 図面.zip"), asked.description);
    check(`${name} 1 担当の AI が受け取れる`, JSON.stringify(await mcp("get_files", { task_id: asked.id, from: 1 })).includes("寸法.txt"));
    check(`${name} 1 欄は空に戻る`, (await ask.locator("textarea").inputValue()) === "" && (await ask.locator(".file-chip").count()) === 0);

    // 1b. 頼んだ後に返事だけが切れても、届いていれば、頼めた事にする。依頼は1件
    const lose = (glob, method = "POST") => p.route(glob, async (r) => {
      if (r.request().method() !== method) return r.fallback();
      await r.fetch();
      return r.abort();
    });
    await lose("**/api/tasks");
    await picker(ask).setInputFiles([file("裏板.zip", ZIP, "application/zip")]);
    await ask.locator("textarea").fill(`AT1794 ${name} 裏板を切る`);
    await send.click();
    await toast("裏板").or(toast("に頼みました")).last().waitFor({ timeout: 15_000 }).catch(() => {});
    for (let i = 0; i < 40 && (await ask.locator("textarea").inputValue()); i++) await p.waitForTimeout(250);
    await p.unroute("**/api/tasks");
    const cutAsk = (await req("GET", "/api/tasks?q=" + encodeURIComponent(`AT1794 ${name} 裏板を切る`))).json.tasks;
    check(`${name} 1 返事だけが切れた時は、届いた事を確かめて、頼めた事にする。依頼は1件`, cutAsk.length === 1 && (await ask.locator("textarea").inputValue()) === "" && (await ask.locator(".file-chip").count()) === 0 && (await ask.locator(".question-notice").count()) === 0, JSON.stringify([cutAsk.length, await ask.locator("textarea").inputValue()]));

    // 2. 断る物は、選んだ時に分かる。欄が閉じていても見える
    await picker(ask).setInputFiles([file("道具.exe", "MZ")]);
    await p.waitForTimeout(200);
    check(`${name} 2 受け取れない種類は、欄の中で断る`, /道具\.exe/.test(String(await ask.locator(".photo-picks-error").allTextContents())), String(await ask.locator(".photo-picks-error").allTextContents()));

    // 3. 返信。文が無くても送れる。送っている間は閉じられず、移って戻っても、もう一度送れない
    const thread = p.locator(`#ai-thread-${work.id}`);
    const open = async (t, label) => {
      const b = p.locator(`#ai-thread-${t.id}`).getByRole("button", { name: label, exact: true });
      await b.evaluate((el) => el.scrollIntoView({ block: "center" }));
      await p.waitForTimeout(500);
      await b.click();
      const box = p.locator(`#ai-thread-${t.id} .ai-reply`);
      await box.waitFor({ timeout: 5_000 });
      return box;
    };
    let box = await open(work, "返信");
    const go = async (b) => {
      await b.evaluate((el) => el.scrollIntoView({ block: "center" }));
      await b.locator("button.primary, button.danger").click();
    };
    let release = null;
    const gate = new Promise((r) => (release = r));
    await p.route("**/api/files/uploads/*", async (route) => {
      await gate;
      return route.continue();
    });
    await picker(box).setInputFiles([file("測った物.zip", ZIP, "application/zip")]);
    await box.locator("textarea").fill("移る前の返信");
    await go(box);
    await p.waitForFunction((id) => /送信中… 0%/.test(document.querySelector(`#ai-thread-${id} .ai-reply .btn.primary`)?.textContent ?? ""), work.id, { timeout: 8_000 }).catch(() => {});
    await box.locator("textarea").press("Escape");
    const shut = await box.evaluate((el) => [el.querySelector("textarea").readOnly, [...el.querySelectorAll("button")].map((b) => b.disabled)]).catch(() => null);
    check(`${name} 3 送っている間は、割合が出て、書き足せず、閉じられない`, !!shut && shut[0] && shut[1].every(Boolean), JSON.stringify(shut));
    await p.locator('a[href="/"]:visible').first().click();
    await p.waitForURL((u) => u.pathname === "/", { timeout: 10_000 });
    await p.goBack();
    await thread.waitFor({ timeout: 15_000 });
    box = await open(work, "返信");
    const again = await box.evaluate((el) => [el.querySelector("textarea").value, el.querySelector("textarea").readOnly, el.querySelector(".btn.primary").disabled, el.querySelector(".file-note")?.textContent ?? ""]);
    release();
    for (let i = 0; i < 40 && !(await names(work.id)).length; i++) await p.waitForTimeout(250);
    await p.waitForTimeout(700);
    const said = (await req("GET", `/api/tasks/${work.id}`)).json.activity.filter((a) => a.action === "comment" && JSON.parse(a.detail).text.startsWith("移る前の返信"));
    check(`${name} 3 移って戻ると、送っている途中だと分かり、もう一度は送れない`, again[0] === "移る前の返信" && again[1] && again[2] && /前に押した分を送っています/.test(again[3]), JSON.stringify(again));
    check(`${name} 3 1回だけ届き、書きかけも消える`, said.length === 1 && (await box.locator("textarea").inputValue()) === "" && (await box.locator("textarea").getAttribute("readonly")) === null, JSON.stringify([said.length, await box.locator("textarea").inputValue()]));
    await p.unroute("**/api/files/uploads/*");
    await picker(box).setInputFiles([file("寸法.csv", "場所,幅\n上,60\n", "text/csv")]);
    await go(box);
    await toast("に返信しました").first().waitFor({ timeout: 15_000 }).catch(() => {});
    check(`${name} 3 文が無くても、ファイルだけで返信できる`, String(await names(work.id)) === "測った物.zip,寸法.csv", String(await names(work.id)));

    // 4. 電波が切れた時は、訳が欄の中に残り、もう一度押すと届く
    box = await open(work, "返信");
    await picker(box).setInputFiles([file("続き.csv", "a,b\n", "text/csv")]);
    await box.locator("textarea").fill("切れる前の返信");
    await p.route(`**/api/tasks/${work.id}/comments`, (r) => r.abort());
    await go(box);
    const why = box.locator(".question-notice");
    await why.waitFor({ timeout: 10_000 }).catch(() => {});
    check(`${name} 4 切れると、訳が欄の中に出て、文も物も残る`, /電波/.test((await why.textContent().catch(() => "")) ?? "") && (await box.locator("textarea").inputValue()) === "切れる前の返信" && (await chip(box, "続き.csv").count()) === 1, (await why.textContent().catch(() => "")) ?? "");
    await p.screenshot({ path: `${SP}/at1794-${name}-cut.png` });
    await p.unroute(`**/api/tasks/${work.id}/comments`);
    await go(box);
    await box.waitFor({ state: "detached", timeout: 15_000 }).catch(() => {});
    check(`${name} 4 もう一度押すと届く`, (await names(work.id)).length === 3);

    // 4b. 届いた後に切れて、確かめる口にもつながらない時。もう一度押しても2つにならず、直した分は別の物として送る
    const wrote = async (head) => (await req("GET", `/api/tasks/${work.id}`)).json.activity.filter((a) => a.action === "comment" && JSON.parse(a.detail).text.startsWith(head)).length;
    const deaf = async () => {
      await lose(`**/api/tasks/${work.id}/comments`);
      await p.route("**/api/sent", (r) => r.abort());
    };
    const hear = async () => {
      await p.unroute(`**/api/tasks/${work.id}/comments`);
      await p.unroute("**/api/sent");
    };
    box = await open(work, "返信");
    await deaf();
    await picker(box).setInputFiles([file("四枚目.csv", "a,b\n", "text/csv")]);
    await box.locator("textarea").fill("届いた返信");
    await go(box);
    await p.waitForFunction((id) => document.querySelector(`#ai-thread-${id} .ai-reply .btn.primary`)?.textContent === "確かめています…", work.id, { timeout: 8_000 }).catch(() => {});
    check(`${name} 4 返事が切れたら、届いたかを確かめていると出す`, (await box.locator("button.primary").textContent().catch(() => "")) === "確かめています…");
    await why.waitFor({ timeout: 20_000 }).catch(() => {});
    const unsure = (await why.textContent().catch(() => "")) ?? "";
    check(`${name} 4 確かめられない時は、届いたか分からないと正直に出す`, /届いたか分かりません/.test(unsure) && /もう一度「返信」/.test(unsure) && /2つになりません/.test(unsure), unsure);
    await hear();
    await go(box);
    await box.waitFor({ state: "detached", timeout: 15_000 }).catch(() => {});
    check(`${name} 4 同じ物をもう一度押しても、1つだけ残る`, (await wrote("届いた返信")) === 1 && (await names(work.id)).length === 4, String(await wrote("届いた返信")));
    box = await open(work, "返信");
    await deaf();
    await picker(box).setInputFiles([file("五枚目.csv", "a,b\n", "text/csv")]);
    await box.locator("textarea").fill("直す前の返信");
    await go(box);
    await why.waitFor({ timeout: 20_000 }).catch(() => {});
    await hear();
    await box.locator("textarea").fill("直した後の返信");
    await go(box);
    await p.waitForFunction((id) => /先に届いていました/.test(document.querySelector(`#ai-thread-${id} .ai-reply .question-notice`)?.textContent ?? ""), work.id, { timeout: 15_000 }).catch(() => {});
    const early = (await why.textContent().catch(() => "")) ?? "";
    check(`${name} 4 直して押すと、直す前の物が届いていた事と、今の物はまだだという事を出す`, /直す前の物が、先に届いていました/.test(early) && (await wrote("直した後の返信")) === 0 && (await box.locator("textarea").inputValue()) === "直した後の返信", early);
    await go(box);
    await box.waitFor({ state: "detached", timeout: 15_000 }).catch(() => {});
    check(`${name} 4 もう一度押すと、直した分が別に届く`, (await wrote("直す前の返信")) === 1 && (await wrote("直した後の返信")) === 1);

    // 4c. 写真を縮めている間に Ctrl+Enter を押しても、文だけを先に送らない
    box = await open(work, "返信");
    await p.evaluate(() => {
      const real = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (...a) {
        window.__shrink = () => ((HTMLCanvasElement.prototype.toBlob = real), real.apply(this, a));
      };
    });
    await box.locator("input[type=file][accept^='image/*']").setInputFiles([{ name: "棚.png", mimeType: "image/png", buffer: await p.screenshot() }]);
    await p.waitForFunction(() => !!window.__shrink, null, { timeout: 8_000 }).catch(() => {});
    await box.locator("textarea").fill("写真つきの返信");
    await box.locator("textarea").press("Control+Enter");
    await p.waitForTimeout(700);
    check(`${name} 4 写真を縮めている間は、Ctrl+Enter でも送らない`, (await wrote("写真つきの返信")) === 0 && (await box.locator("textarea").inputValue()) === "写真つきの返信");
    await p.evaluate(() => window.__shrink());
    await box.locator(".photo-picks-thumbs li").first().waitFor({ timeout: 8_000 }).catch(() => {});
    await box.locator("textarea").press("Control+Enter");
    await box.waitFor({ state: "detached", timeout: 15_000 }).catch(() => {});
    check(`${name} 4 縮め終わると、写真と文が一緒に届く`, (await wrote("写真つきの返信")) === 1);

    // 5. 続けて依頼・ほかの答え
    box = await open(reported, "続けて依頼する");
    await picker(box).setInputFiles([file("色見本.pdf", PDF, "application/pdf")]);
    await go(box);
    await toast("を続けて依頼しました").first().waitFor({ timeout: 15_000 }).catch(() => {});
    const back = (await req("GET", `/api/tasks/${reported.id}`)).json;
    check(`${name} 5 続けて依頼は、PDF だけでも送れて、AI に戻る`, String(back.files.map((f) => f.name)) === "色見本.pdf" && back.task.status === "todo", `${back.task.status} ${back.files.length}`);
    box = await open(quiz, "ほかの答えを書く");
    await picker(box).setInputFiles([file("好きな色.txt", "うすい緑", "text/plain")]);
    await box.locator("textarea").fill("この色にする");
    await go(box);
    await toast("に答えました").first().waitFor({ timeout: 15_000 }).catch(() => {});
    const quizMd = JSON.stringify((await req("GET", `/api/tasks/${quiz.id}/briefing`, undefined, AI)).json);
    check(`${name} 5 質問の答えにも添えられ、AI に案内が渡る`, String(await names(quiz.id)) === "好きな色.txt" && quizMd.includes("この色にする") && quizMd.includes("get_files で from=1"), String(await names(quiz.id)));
    await p.waitForTimeout(800);
    const shown = await p.locator(".ai-page").textContent();
    check(`${name} 5 AI への案内(get_files)は、画面に出さない`, !shown.includes("get_files"));

    // 6. タスクの詳細: 依頼に添えたファイルは、説明の下に札で出る。コメントに添えた物は、コメントの下だけ
    await p.goto(`${B}/tasks/${asked.id}`);
    const under = p.locator(".detail-main .file-chip", { hasText: "図面.zip" });
    await under.waitFor({ timeout: 15_000 }).catch(() => {});
    check(`${name} 6 依頼に添えたファイルが、説明の下に出る`, (await under.count()) === 1);
    await under.locator(".file-open").click();
    await p.locator(".detail-main .file-zip").waitFor({ timeout: 8_000 }).catch(() => {});
    check(`${name} 6 押すと、zip の中の名前が見える`, ((await p.locator(".detail-main .file-zip").textContent().catch(() => "")) ?? "").includes("寸法.txt"));
    await p.screenshot({ path: `${SP}/at1794-${name}-detail.png` });
    await p.goto(`${B}/tasks/${work.id}`);
    await p.locator(".comment-card .file-chip").first().waitFor({ timeout: 15_000 }).catch(() => {});
    check(`${name} 6 返信に添えた物は、コメントの下だけに出る`, (await p.locator(".comment-card .file-chip").count()) === 6 && (await p.locator(".file-chip").count()) === 6, String(await p.locator(".file-chip").count()));

    // 7. 秘書の窓: PDF と文字だけ
    await req("POST", "/api/chat/key", { key: KEY });
    await p.goto(`${B}/`);
    if (phone) await p.locator(".chat-fab").tap();
    else await p.locator(".sidebar .nav-button", { hasText: "秘書と話す" }).click();
    const chat = p.locator("section.ai-chat");
    await chat.waitFor({ timeout: 10_000 });
    const compose = chat.locator(".ai-chat-compose");
    const cpick = compose.locator("input[type=file][accept*='.pdf']");
    check(`${name} 7 選ぶ窓は、PDF と文字だけを出す`, !(await cpick.getAttribute("accept")).includes(".zip") && !(await cpick.getAttribute("accept")).includes(".mp4"));
    await cpick.setInputFiles([file("動く棚.mp4", Buffer.from("....ftypisom"), "video/mp4")]);
    await p.waitForTimeout(200);
    const no = String(await compose.locator(".photo-picks-error").allTextContents());
    check(`${name} 7 動画は、選んだ時に断り、添える先を案内する`, /動く棚\.mp4/.test(no) && /コメント/.test(no) && (await compose.locator(".file-chip").count()) === 0, no);
    await cpick.setInputFiles([file("用紙.pdf", PDF, "application/pdf"), file("覚え.txt", "締切は金曜日", "text/plain")]);
    await compose.locator("textarea").fill("出す物を札にして");
    await p.screenshot({ path: `${SP}/at1794-${name}-compose.png` });
    // 長さを確かめている間(受付が受け取るまで)は、足せない
    let pass = null;
    wait = new Promise((r) => (pass = r));
    await compose.locator("button.primary").click();
    await p.waitForTimeout(400);
    const held = [await compose.locator("textarea").getAttribute("readonly"), await compose.locator(".file-pick-btn").isDisabled(), await compose.locator("button.primary").textContent()];
    check(`${name} 7 受け取るまでは、書き足せず、足せない`, held[0] !== null && held[1] && held[2] === "送信中…", JSON.stringify(held));
    pass();
    wait = null;
    const card = chat.locator(".ai-chat-card", { hasText: `AT1794 ${who} 用紙を出す` }).last();
    await card.waitFor({ timeout: 15_000 }).catch(() => {});
    const docs = requests.filter((r) => r.messages.some((m) => m.content.some?.((b) => b.type === "document"))).at(0)?.messages.at(-1).content.filter((b) => b.type === "document") ?? [];
    check(`${name} 7 PDF と文字の中身が、秘書に届く`, docs.length === 2 && docs[0].source.data === PDF.toString("base64") && docs[1].source.data === "締切は金曜日", JSON.stringify(docs).slice(0, 200));
    check(`${name} 7 自分の発言に札が並び、欄は空に戻る`, (await chat.locator(".ai-msg.me").last().locator(".file-chip").count()) === 2 && (await compose.locator(".file-chip").count()) === 0 && (await compose.locator("textarea").inputValue()) === "");
    check(`${name} 7 札は、写すファイルの数を出す`, ((await card.locator(".ai-chat-card-photos").textContent().catch(() => "")) ?? "") === "押すと、ファイル 2個も付けます");
    await chat.locator(".ai-msg.me").last().locator(".file-chip", { hasText: "覚え.txt" }).locator(".file-open").click();
    await chat.locator(".file-text").waitFor({ timeout: 8_000 }).catch(() => {});
    check(`${name} 7 文字のファイルは、その場で読める`, (await chat.locator(".file-text").textContent().catch(() => "")) === "締切は金曜日");
    await p.waitForTimeout(1_000);
    await p.screenshot({ path: `${SP}/at1794-${name}-chat.png` });
    // PDF は、アプリの中の枠で開く。Escape では、開いた面だけを閉じる
    const pdfAt = p.waitForResponse((r) => /\/api\/chat\/files\//.test(r.url()), { timeout: 10_000 }).catch(() => null);
    await chat.locator(".ai-msg.me").last().locator(".file-chip", { hasText: "用紙.pdf" }).locator(".file-open").click();
    const head = (await pdfAt)?.headers() ?? {};
    await p.waitForTimeout(500);
    check(`${name} 7 PDF を、アプリの中の枠で開ける`, head["x-frame-options"] === "SAMEORIGIN" && head["content-security-policy"]?.includes("frame-ancestors 'self'") && (await p.locator(".pdf-view iframe").count()) === 1 && !p.frames().some((f) => f.url().startsWith("chrome-error")), JSON.stringify([head["x-frame-options"], p.frames().map((f) => f.url())]));
    await p.locator(".pdf-view .btn", { hasText: "閉じる" }).press("Escape");
    await p.locator(".pdf-view").waitFor({ state: "detached", timeout: 5_000 }).catch(() => {});
    check(`${name} 7 Escape は、PDF の面だけを閉じ、秘書の窓は開いたまま`, (await p.locator(".pdf-view").count()) === 0 && (await chat.count()) === 1);
    await card.getByRole("button", { name: "タスクにする" }).click();
    await card.locator(".ai-link").waitFor({ timeout: 10_000 }).catch(() => {});
    const cut = (await req("GET", "/api/tasks?q=" + encodeURIComponent(`AT1794 ${who} 用紙を出す`))).json.tasks.at(0);
    check(`${name} 7 札を押すと、ファイルもタスクに写る`, String(await names(cut.id)) === "用紙.pdf,覚え.txt" && ((await card.locator(".ai-chat-card-photos").textContent()) ?? "") === "ファイル 2個を付けました", String(await names(cut.id)));
    await req("PATCH", `/api/tasks/${cut.id}`, { status: "archived", title: "済" });

    // 7b. 届いた後に返事だけが切れても、発言は1つ。送っている間に窓を閉じて開き直しても、送った発言が出る
    const spoke = (s) => chat.locator(".ai-msg.me", { hasText: s }).count();
    await lose("**/api/chat");
    await cpick.setInputFiles([file("追記.txt", "机も", "text/plain")]);
    await compose.locator("textarea").fill(`途中で切れる発言 ${name}`);
    await compose.locator("button.primary").click();
    for (let i = 0; i < 60 && (await compose.locator("textarea").inputValue()); i++) await p.waitForTimeout(250);
    await p.waitForTimeout(800);
    await p.unroute("**/api/chat");
    check(`${name} 7 返事だけが切れても、届いた事を確かめて欄を空にし、発言は1つだけ`, (await spoke(`途中で切れる発言 ${name}`)) === 1 && (await compose.locator("textarea").inputValue()) === "" && (await compose.locator(".file-chip").count()) === 0 && (await compose.locator(".question-notice").count()) === 0, String(await spoke(`途中で切れる発言 ${name}`)));
    let pass2 = null;
    wait = new Promise((r) => (pass2 = r));
    await cpick.setInputFiles([file("続き.txt", "椅子も", "text/plain")]);
    await compose.locator("textarea").fill(`閉じている間の発言 ${name}`);
    await compose.locator("button.primary").click();
    await p.waitForTimeout(400);
    await chat.locator(".ai-chat-head button[aria-label$='の窓を閉じる']").click();
    await chat.waitFor({ state: "detached", timeout: 5_000 }).catch(() => {});
    if (phone) await p.locator(".chat-fab").tap();
    else await p.locator(".sidebar .nav-button", { hasText: "秘書と話す" }).click();
    await chat.waitFor({ timeout: 10_000 });
    await p.waitForTimeout(600);
    const mid = [await compose.locator("textarea").getAttribute("readonly"), await spoke(`閉じている間の発言 ${name}`)];
    pass2();
    wait = null;
    await chat.locator(".ai-msg.me", { hasText: `閉じている間の発言 ${name}` }).waitFor({ timeout: 10_000 }).catch(() => {});
    check(`${name} 7 送っている間に閉じて開き直しても、送った発言が話の欄に出る`, mid[0] !== null && mid[1] === 0 && (await spoke(`閉じている間の発言 ${name}`)) === 1 && (await compose.locator("textarea").inputValue()) === "", JSON.stringify([mid, await spoke(`閉じている間の発言 ${name}`)]));
    await p.waitForTimeout(3_500);

    // 8. 長すぎる物は、送る前に止まる。訳は欄の中に残り、文と物も残る
    tokens = 150_000;
    const sentBefore = requests.length;
    await cpick.setInputFiles([file("長い本.txt", "あ".repeat(500), "text/plain")]);
    await compose.locator("textarea").fill("これを読んで");
    await compose.locator("button.primary").click();
    await compose.locator(".question-notice").waitFor({ timeout: 10_000 }).catch(() => {});
    const long = (await compose.locator(".question-notice").textContent().catch(() => "")) ?? "";
    check(`${name} 8 長すぎる物は、送る前に止まり、文も物も残る`, /長すぎて/.test(long) && requests.length === sentBefore && (await compose.locator("textarea").inputValue()) === "これを読んで" && (await compose.locator(".file-chip").count()) === 1 && (await compose.locator("textarea").getAttribute("readonly")) === null, long);
    tokens = 1200;
    check(`${name} 8 AI の鍵では、秘書の窓のファイルを読めない`, (await fetch(`${B}/api/chat/files/x`, { headers: { Authorization: `Bearer ${TOKEN}` } })).status === 403);
    await compose.locator(".file-remove").click();
    await compose.locator("textarea").fill("");
    for (const t of [work, reported, quiz, asked, ...cutAsk]) await req("PATCH", `/api/tasks/${t.id}`, { status: "archived" });
    await req("POST", "/api/chat/key", { key: null });
    requests.length = 0;
    await ctx.close();
  }
  check("例外なし", errors.length === 0, errors.join(" / "));
} catch (e) {
  fail++;
  console.log("FAIL 例外", e?.stack ?? e);
} finally {
  await browser.close();
  mock.close();
}
console.log(fail ? `${fail} FAILED` : "ALL PASS");
process.exit(fail ? 1 : 0);
