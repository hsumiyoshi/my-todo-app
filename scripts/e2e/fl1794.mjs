import { chromium } from "playwright-core";
// #1794: コメントに、PDF と文字のファイルを添える。scripts/e2e/run.sh から起動する
// - 「ファイル」で選ぶ・PC では貼る・落とす。送る前に名前と大きさが並び、× で外せる
// - 送ると、名前・種類・大きさの札が付く。文字はその場に、PDF は「閉じる」のある面で開く
// - 担当の AI は、返信待ちの文から get_files で読める
// - 添えられない種類(7z など)は、送る前に断る。書いた文は消えない(動画・zip は mv1794 で確かめる)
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
const req = async (m, p, b) => {
  const r = await fetch(B + p, { method: m, headers: { Cookie: COOKIE, "content-type": "application/json", origin: B }, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const BIZ = "claude-code:haruki";
const mcp = async (name, args = {}) => {
  const raw = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": BIZ, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  return JSON.parse(raw.split("\n").find((l) => l.startsWith("data:")).slice(5)).result.content;
};
const PDF = Buffer.from(
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n"
);
const LOG = Array.from({ length: 80 }, (_, i) => `${String(i + 1).padStart(3, "0")} 棚板 ${60 + i}cm を測った`).join("\n");
const file = (name, body, mimeType = "") => ({ name, mimeType, buffer: Buffer.isBuffer(body) ? body : Buffer.from(body, "utf8") });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  for (const [name, viewport] of [["pc", { width: 1280, height: 900 }], ["phone", { width: 390, height: 844 }]]) {
    const t = (await req("POST", "/api/tasks", { title: `FL1794 ${name} 棚を直す`, status: "todo", assigneeType: "ai", assigneeId: BIZ })).json.task;
    const ctx = await browser.newContext({ viewport, timezoneId: "Asia/Tokyo", ...(name === "phone" ? { isMobile: true, hasTouch: true } : {}) });
    await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
    const p = await ctx.newPage();
    p.on("pageerror", (e) => errors.push(`${name}: ${String(e)}`));
    await p.goto(`${B}/tasks/${t.id}`);
    const box = p.locator(".comment-box textarea").first();
    await box.waitFor({ timeout: 15_000 });
    await p.locator(".send-note").first().waitFor();
    await p.waitForTimeout(700);
    await box.click();
    const picker = p.locator(".comment-box input[type=file][accept*='.csv']");
    const picked = p.locator(".comment-box .file-chip");
    const errorLine = p.locator(".comment-box .photo-picks-error");
    const sendBtn = p.locator(".send-btn");
    const wide = () => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

    // 1. 選ぶ。添えられない種類は、その場で断り、書いた文と選んだ物は残る
    await box.fill("この中から選んでください");
    await picker.setInputFiles([file("見積 とても長い名前の書類 とても長い名前の書類 とても長い名前の書類.pdf", PDF, "application/pdf"), file("寸法.txt", LOG, "text/plain"), file("旅行.7z", "7z", "application/x-7z-compressed")]);
    check(`${name} 1 選んだ2つが並び、7z だけを断る`, (await picked.count()) === 2 && /「旅行\.7z」は、この形のままでは添えられません\(zip にまとめると添えられます\)/.test(await errorLine.textContent()), await errorLine.allTextContents().then(String));
    check(`${name} 1 書いた文は残り、横にはみ出さない`, (await box.inputValue()) === "この中から選んでください" && (await wide()) <= 0, String(await wide()));
    const size = (sel) => p.locator(sel).first().evaluate((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; });
    const [x, fileBtn, photoBtn] = [await size(".comment-box .file-remove"), await size(".comment-box .file-pick-btn"), await size(".comment-box .photo-pick-btn")];
    check(`${name} 1 × は指で押せる大きさ。「ファイル」は「写真」と同じ高さ`, x[0] >= 44 && x[1] >= 40 && fileBtn[1] === photoBtn[1] && fileBtn[0] >= 44, JSON.stringify([x, fileBtn, photoBtn]));
    await p.screenshot({ path: `${SP}/fl1794-${name}-pick.png` });
    // 外して、選び直す
    await picked.nth(1).locator(".file-remove").click();
    check(`${name} 1 × で外れる`, (await picked.count()) === 1);
    await picker.setInputFiles([file("寸法.txt", LOG, "text/plain")]);

    // 2. 写真を「ファイル」で選んでも、写真として添う
    const png = Buffer.from(await p.evaluate(() => { const c = document.createElement("canvas"); c.width = c.height = 40; const g = c.getContext("2d"); for (let i = 0; i < 40; i += 4) { g.fillStyle = i % 8 ? "#c63" : "#36c"; g.fillRect(i, 0, 4, 40); } return c.toDataURL("image/png").split(",")[1]; }), "base64");
    await picker.setInputFiles([file("棚.png", png, "image/png")]);
    await p.locator(".comment-box .capture-thumb").first().waitFor({ timeout: 8_000 }).catch(() => {});
    check(`${name} 2 写真は、写真の並びに入る`, (await p.locator(".comment-box .capture-thumb").count()) === 1 && (await picked.count()) === 2);

    // 3. 送る → 札が付く。欄は空になる
    await sendBtn.click();
    const chips = p.locator(".comment-files .file-chip");
    await chips.first().waitFor({ timeout: 15_000 }).catch(() => {});
    const card = p.locator(".comment-card", { has: p.locator(".comment-files") }).first();
    const cardText = (await card.textContent().catch(() => "")) ?? "";
    check(`${name} 3 送ると、名前・種類・大きさの札が付く`, (await chips.count()) === 2 && /PDF.*見積/.test(await chips.first().textContent()) && /文字寸法\.txt\dKB/.test(await chips.nth(1).textContent()), await chips.allTextContents().then(String));
    check(`${name} 3 欄は空に戻り、AI 向けの読み方は画面に出ない`, (await box.inputValue()) === "" && (await picked.count()) === 0 && !cardText.includes("get_files") && cardText.split("寸法.txt").length === 2, cardText.slice(0, 200));
    check(`${name} 3 札は横にはみ出さない`, (await wide()) <= 0, String(await wide()));

    const seen = await chips.first().locator(".file-save").evaluate((e) => [getComputedStyle(e).color, getComputedStyle(e.closest(".file-chip")).backgroundColor]);
    check(`${name} 3 「保存」の字が、地の色に溶けない`, seen[0] !== seen[1], seen.join(" / "));

    // 4. 文字のファイルは、押すとその場に開く。もう一度押すと閉じる
    await chips.nth(1).locator(".file-open").click();
    const pre = p.locator(".file-text");
    await pre.waitFor({ timeout: 8_000 }).catch(() => {});
    const inner = await pre.evaluate((el) => ({ text: el.textContent, scroll: el.scrollHeight > el.clientHeight, side: el.scrollWidth - el.clientWidth })).catch(() => null);
    check(`${name} 4 中身がその場に出て、枠の中で送れる`, inner?.text === LOG && inner.scroll && inner.side <= 0, JSON.stringify({ ...inner, text: inner?.text?.length }));
    await p.screenshot({ path: `${SP}/fl1794-${name}-text.png` });
    await chips.nth(1).locator(".file-open").click();
    check(`${name} 4 もう一度押すと閉じる`, (await pre.count()) === 0);

    // 5. PDF は「閉じる」のある面で開く。閉じる・Escape の後も、タスクの画面のまま
    const [res] = await Promise.all([p.waitForResponse((r) => r.url().includes("/api/files/") && !r.url().includes("view=")), chips.first().locator(".file-open").click()]);
    const h = res.headers();
    check(`${name} 5 PDF として届き、このアプリの中の枠でだけ開ける`, res.status() === 200 && h["content-type"] === "application/pdf" && h["x-frame-options"] === "SAMEORIGIN" && h["content-security-policy"].includes("frame-ancestors 'self'") && h["x-content-type-options"] === "nosniff", JSON.stringify([h["content-type"], h["x-frame-options"], h["content-security-policy"]]));
    const view = p.locator(".pdf-view");
    const close = view.getByRole("button", { name: "閉じる" });
    const save = await view.locator("a[download]").evaluate((a) => [a.getAttribute("href"), a.getAttribute("download")]);
    check(`${name} 5 面からも、元の名前で保存できる`, /\?download=1$/.test(save[0]) && save[1].startsWith("見積") && save[1].endsWith(".pdf"), save.join(" "));
    const area = await close.boundingBox();
    check(`${name} 5 「閉じる」が画面の中にあり、押せる大きさ`, !!area && area.x + area.width <= viewport.width && area.y >= 0 && area.width >= 44 && area.height >= 40, JSON.stringify(area));
    await p.screenshot({ path: `${SP}/fl1794-${name}-pdf.png` });
    await close.click();
    check(`${name} 5 閉じると、タスクの画面に戻る`, (await view.count()) === 0 && p.url().endsWith(`/tasks/${t.id}`) && (await chips.count()) === 2);
    await chips.first().locator(".file-open").click();
    await view.waitFor();
    await p.keyboard.press("Escape");
    await p.waitForTimeout(200);
    check(`${name} 5 Escape でも閉じる`, (await view.count()) === 0);

    // 6. ほかの頁では、今までどおり枠に入れられない
    const page = await fetch(`${B}/login`);
    check(`${name} 6 ほかの頁の守りは変わらない`, page.headers.get("x-frame-options") === "DENY" && page.headers.get("content-security-policy").includes("frame-ancestors 'none'"));

    // 7. 担当の AI は、返信待ちから読める
    const start = JSON.parse((await mcp("start_session", { peek: true }))[0].text);
    const row = start.needsResponse.find((x) => x.task.id === t.id);
    check(`${name} 7 返信待ちに、読み方が付いて届く`, /get_files で from=1 から読む/.test(JSON.stringify(row ?? {})), JSON.stringify(row ?? {}).slice(0, 200));
    const list = JSON.parse((await mcp("get_files", { task_id: t.id }))[0].text);
    const pdf = await mcp("get_files", { task_id: t.id, from: 1 });
    const text = await mcp("get_files", { task_id: t.id, from: 2 });
    check(`${name} 7 一覧・PDF・文字を、元の中身のまま読める`, list.files.length === 2 && Buffer.from(pdf[1].resource.blob, "base64").equals(PDF) && pdf[1].resource.mimeType === "application/pdf" && text[1].text === LOG);

    if (name === "pc") {
      // 8. 貼り付けと、引いて落とす(PC)。欄の外に落としても、画面は消えない
      const drop = (sel, type) =>
        p.evaluate(
          ([s, kind]) => {
            const dt = new DataTransfer();
            dt.items.add(new File(["a,b\n1,2"], kind === "paste" ? "貼った.csv" : "落とした.md", { type: "text/plain" }));
            const el = document.querySelector(s);
            if (kind === "paste") return el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
            el.dispatchEvent(new DragEvent("dragover", { dataTransfer: dt, bubbles: true, cancelable: true }));
            // 受け取った時は false(ブラウザに、ファイルを開かせない)
            return el.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
          },
          [sel, type]
        );
      const pasted = await drop(".comment-box textarea", "paste");
      const dropped = await drop(".comment-box", "drop");
      await p.waitForTimeout(200);
      check("pc 8 貼っても落としても添う", !pasted && !dropped && (await picked.allTextContents()).join().includes("貼った.csv") && (await picked.allTextContents()).join().includes("落とした.md"), await picked.allTextContents().then(String));
      const outside = await drop("h1, .detail-cols, main", "drop");
      check("pc 8 欄の外に落としても、画面を離れない", !outside && (await picked.count()) === 2 && p.url().endsWith(`/tasks/${t.id}`));
      // 9. サーバーが断った時は、書いた文と選んだ物が残る(名前は .txt、中身は写真)
      await picker.setInputFiles([file("違う中身.txt", png, "text/plain")]);
      await box.fill("これは送れない");
      await sendBtn.click();
      const why = p.locator(".comment-box", { hasText: "文字として読めませんでした" });
      await why.waitFor({ timeout: 8_000 }).catch(() => {});
      check("pc 9 断られても、文と選んだ物が残る", (await why.count()) === 1 && (await box.inputValue()) === "これは送れない" && (await picked.count()) === 3);
      check("pc 9 断られた文は、コメントに残らない", !(await req("GET", `/api/tasks/${t.id}`)).json.activity.some((a) => String(a.detail).includes("これは送れない")));
    }
    await req("PATCH", `/api/tasks/${t.id}`, { status: "archived" });
    await ctx.close();
  }
  // 10. 上限に近い PDF(10MB)も、欠けずに届く
  const big = (await req("POST", "/api/tasks", { title: "FL1794 大きい書類", status: "todo" })).json.task;
  const form = new FormData();
  const body = Buffer.concat([PDF, Buffer.alloc(10_000_000 - PDF.length, 32)]);
  form.append("text", "大きい書類");
  form.append("files", new Blob([body]), "大きい.pdf");
  const r = await fetch(`${B}/api/tasks/${big.id}/comments`, { method: "POST", headers: { Cookie: COOKIE, origin: B }, body: form });
  const meta = (await req("GET", `/api/tasks/${big.id}`)).json.files[0];
  const back = meta ? Buffer.from(await (await fetch(`${B}/api/files/${meta.id}`, { headers: { Cookie: COOKIE } })).arrayBuffer()) : null;
  const viaAi = meta ? await mcp("get_files", { task_id: big.id, from: 1 }) : null;
  check("10 10MB の PDF が、欠けずに往復する", r.status === 201 && back?.equals(body) && Buffer.from(viaAi[1].resource.blob, "base64").equals(body), `${r.status} ${back?.length}`);
  await req("PATCH", `/api/tasks/${big.id}`, { status: "archived" });
  check("例外なし", errors.length === 0, errors.join(" / "));
} catch (e) {
  check("例外", false, String(e).slice(0, 400));
}
await browser.close();
console.log(fail ? `NG ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
