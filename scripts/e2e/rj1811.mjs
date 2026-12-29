import { chromium } from "playwright-core";
// #1811: タスクの窓の「続けて依頼する」に、写真とファイルを添える。scripts/e2e/run.sh から起動する。
// #1794 では AI の画面の同じ名前の欄だけに付け、窓の欄は1行の文だけのままだった
// - スマホの下からせり上がる面・PC の右の欄・タスクのページの3か所で、選ぶ・送る・担当の AI が読む、まで通る
// - 文が無くても、ファイルだけで送れる。送っている間は書き足せず、窓を閉じて開き直しても、もう一度は送れない
// - 電波が切れても、文と物が残り、2つにならない
// - 決める事のある報告では、添えたまま選択肢で返せない(添えた物が、黙って落ちない)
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
const AI = "claude-code:rj1811";
const req = async (m, p, b, ai) => {
  const head = ai ? { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": AI } : { Cookie: COOKIE, origin: B };
  const r = await fetch(B + p, { method: m, headers: { ...head, "content-type": "application/json" }, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const mcp = async (name, args) => {
  const raw = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": AI, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  return JSON.parse(raw.split("\n").find((l) => l.startsWith("data:")).slice(5)).result.content;
};
const file = (name, buffer, mimeType = "") => ({ name, mimeType, buffer: Buffer.from(buffer) });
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
const LONG = Array.from({ length: 40 }, (_, i) => `${i + 1}つ目の段落です。報告の中身が続きます。`).join("\n\n");
const REPORT = `## 何の話か\n\n棚の話です。\n\n${LONG}\n\n## あなたの分\n\nあなたの分は、ありません`;
const HEAD = { ask: "棚の色は、どちらにするか", options: ["白", "木の色"], recommended: "白", recommended_reason: "部屋に合うため", background: "塗る前に決めるため", if_undecided: "塗り始められない" };
const detail = async (id) => (await req("GET", `/api/tasks/${id}`)).json;
const rejects = async (id) => (await detail(id)).activity.filter((a) => a.action === "comment" && JSON.parse(a.detail).kind === "reject").map((a) => JSON.parse(a.detail).text.replace(/^🔙 差し戻し: ?/, ""));
const until = async (fn, ms = 15_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v || Date.now() > end) return v;
    await new Promise((ok) => setTimeout(ok, 200));
  }
};

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const VIEWS = [
  { name: "phone", phone: true, size: { width: 390, height: 844 } },
  { name: "small", phone: true, size: { width: 375, height: 667 } },
  { name: "pc", size: { width: 1440, height: 900 } },
  { name: "page", page: true, size: { width: 1200, height: 800 } },
  { name: "phonepage", page: true, phone: true, size: { width: 390, height: 844 } },
];
try {
  for (const v of VIEWS) {
    const n = v.name;
    const make = async (title, decisions) => {
      const t = (await req("POST", "/api/tasks", { title: `RJ1811 ${n} ${title}`, description: "棚を直す", status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;
      await mcp("claim_task", { task_id: t.id });
      await mcp("complete_task", { id: t.id, report: REPORT, purpose: "棚を使えるようにする", ...(decisions ? { decisions } : {}) });
      return t;
    };
    const ctx = await browser.newContext({ viewport: v.size, timezoneId: "Asia/Tokyo", ...(v.phone ? { isMobile: true, hasTouch: true } : {}) });
    await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
    await ctx.addInitScript(() => localStorage.setItem("todo:ios-hint-dismissed", "1"));
    const p = await ctx.newPage();
    p.on("pageerror", (e) => errors.push(`${n}: ${String(e)}`));
    await p.goto(`${B}/todo`);
    await p.waitForTimeout(500);
    const toast = (s) => p.locator(".app-toast", { hasText: s });
    /** 報告の返事の欄。窓では下の端に留まり、ページでは流れの中にある */
    const area = v.page ? p.locator(".detail-question.report") : p.locator(".reply-dock");
    const form = area.locator("form.question-free");
    const pickFile = form.locator("input[type=file][accept*='.csv']");
    const pickPhoto = form.locator("input[type=file][accept^='image/*']");
    const send = form.locator("button[type=submit]");
    const chip = (s) => form.locator(".file-chip", { hasText: s });
    const show = async (t) => {
      if (v.page) await p.goto(`${B}/tasks/${t.id}`);
      else {
        if (await p.locator(".modal-overlay").count()) {
          await p.locator(".task-modal .modal-close").click();
          await p.locator(".modal-overlay").waitFor({ state: "detached", timeout: 5_000 });
        }
        await p.evaluate((d) => window.dispatchEvent(new CustomEvent("todo:open-task", { detail: d })), { id: t.id });
        if (v.phone) {
          await p.locator(".ask-bar-open").tap();
          await p.waitForTimeout(1600);
        }
      }
      await area.waitFor({ timeout: 15_000 });
    };
    /** 書く欄を開く */
    const write = async () => {
      if (!(await form.count())) await area.getByRole("button", { name: "続けて依頼する", exact: true }).click();
      await form.waitFor({ timeout: 5_000 });
    };
    /** 見える範囲にあり、真ん中を押すとその物に当たるか */
    const reachable = (loc) =>
      loc.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return r.top >= 0 && r.bottom <= innerHeight + 0.5 && r.left >= 0 && r.right <= innerWidth + 0.5 && (at === el || el.contains(at));
      });

    // 1. ボタンが出て、写真・文字・zip を選んで送ると、担当の AI が全部読める
    const T1 = await make("塗り直し");
    await show(T1);
    await write();
    const btns = [form.locator(".photo-pick-btn", { hasText: "写真" }), form.locator(".file-pick-btn")];
    const boxes = await Promise.all(btns.map((b) => b.boundingBox().catch(() => null)));
    check(`${n} 1 「写真」と「ファイル」のボタンが出て、押せる`, boxes.every((b) => b && (!v.phone || b.height >= 43.5)) && (await reachable(btns[0])) && (await reachable(btns[1])) && (await reachable(send)), JSON.stringify(boxes));
    await p.screenshot({ path: `${SP}/rj1811-${n}-open.png` });
    if (v.phone && !v.page) {
      // キーボードが出ると、返事の欄が低くなる(iPhone の高さをまねる)
      const kb = v.size.height > 700 ? 336 : 260;
      const text = form.locator("input:not([type=file])");
      await text.tap();
      await p.evaluate((h) => document.documentElement.style.setProperty("--kb-inset", `${h}px`), kb);
      await p.waitForTimeout(400);
      const low = await send.evaluate((el, h) => el.getBoundingClientRect().bottom <= innerHeight - h, kb);
      check(`${n} 1 キーボードが出ても、書く欄と「送る」が見える`, low && (await reachable(send)) && (await reachable(text)));
      await p.screenshot({ path: `${SP}/rj1811-${n}-kb.png` });
      await p.evaluate(() => document.documentElement.style.removeProperty("--kb-inset"));
      await p.waitForTimeout(300);
    }
    check(`${n} 1 何も書かず、何も添えていなければ、送れない`, await send.isDisabled());
    await form.locator("input:not([type=file])").fill("見本の色に塗り直して");
    await pickFile.setInputFiles([file("寸法.csv", "場所,幅\n上,60\n", "text/csv"), file("図面.zip", ZIP, "application/zip")]);
    await pickPhoto.setInputFiles([{ name: "棚.png", mimeType: "image/png", buffer: await p.screenshot() }]);
    await form.locator(".photo-picks-thumbs li").first().waitFor({ timeout: 8_000 }).catch(() => {});
    check(`${n} 1 選んだ物が並ぶ`, (await chip("寸法.csv").count()) === 1 && (await chip("図面.zip").count()) === 1 && (await form.locator(".photo-picks-thumbs li").count()) === 1);
    check(`${n} 1 添えた後も、「送る」が見える所にある。横にはみ出さない`, (await reachable(send)) && (await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)));
    await p.screenshot({ path: `${SP}/rj1811-${n}-picked.png` });
    await send.click();
    await toast("を続けて依頼しました").first().waitFor({ timeout: 15_000 }).catch(() => {});
    check(`${n} 1 知らせに、添えた数が出る`, /写真 1枚・ファイル 2個を添えた/.test((await toast("を続けて依頼しました").first().textContent().catch(() => "")) ?? ""));
    const back = await detail(T1.id);
    const [said] = await rejects(T1.id);
    check(`${n} 1 担当の AI に戻り、頼む文に案内が付く`, back.task.status === "todo" && back.task.assigneeId === AI && said.startsWith("見本の色に塗り直して") && /get_files/.test(said) && /get_attachments/.test(said), `${back.task.status} ${said}`);
    const mine = JSON.parse((await mcp("start_session", {}))[0].text).rejected.find((r) => r.task.id === T1.id);
    check(`${n} 1 担当の AI の「差し戻し」の欄に出る`, !!mine && JSON.stringify(mine).includes("見本の色に塗り直して"));
    const list = JSON.stringify(await mcp("get_files", { task_id: T1.id }));
    check(`${n} 1 担当の AI が、名前の一覧と中身を読める`, list.includes("寸法.csv") && list.includes("図面.zip") && JSON.stringify(await mcp("get_files", { task_id: T1.id, from: 1 })).includes("上,60"), list.slice(0, 300));
    check(`${n} 1 担当の AI が、写真を読める`, (await mcp("get_attachments", { task_id: T1.id })).some((c) => c.type === "image"));
    await p.locator(".comment-card .file-chip").first().waitFor({ timeout: 8_000 }).catch(() => {});
    check(`${n} 1 送った後のコメントに、札が出る。AI への案内は出さない`, (await p.locator(".comment-card .file-chip").count()) === 2 && !((await p.locator(".comments").textContent()) ?? "").includes("get_files"), String(await p.locator(".comment-card .file-chip").count()));

    // 2. 受け取れない種類は、選んだ時に断る。文が無くても、ファイルだけで送れる
    const T2 = await make("取っ手");
    await show(T2);
    await write();
    check(`${n} 2 前の報告に添えた物と、書いた文は残っていない`, (await form.locator(".file-chip").count()) === 0 && (await form.locator("input:not([type=file])").inputValue()) === "");
    await pickFile.setInputFiles([file("道具.exe", "MZ")]);
    await p.waitForTimeout(300);
    check(`${n} 2 受け取れない種類は、欄の中で断る`, /道具\.exe/.test(String(await form.locator(".photo-picks-error").allTextContents())) && (await send.isDisabled()));
    // 送っている間は書き足せず、窓を閉じて開き直しても、もう一度は送れない
    let release = null;
    const gate = new Promise((r) => (release = r));
    await p.route(`**/api/review/${T2.id}`, async (r) => {
      await gate;
      return r.continue();
    });
    await pickFile.setInputFiles([file("取っ手.csv", "色,黒\n", "text/csv")]);
    await send.click();
    await p.waitForTimeout(400);
    const locked = await form.evaluate((el) => [el.querySelector("input").readOnly, [...el.querySelectorAll("button")].every((b) => b.disabled), el.querySelector("[type=submit]").textContent]);
    check(`${n} 2 送っている間は、書き足せず、押し直せない`, locked[0] && locked[1] && /送信中/.test(locked[2]), JSON.stringify(locked));
    if (!v.page) {
      await show(T2);
      const note = ((await area.textContent()) ?? "").includes("前に押した分を送っています");
      const off = await area.getByRole("button", { name: "続けて依頼する", exact: true }).isDisabled();
      check(`${n} 2 窓を閉じて開き直すと、送っている途中だと分かり、押せない`, note && off, JSON.stringify([note, off]));
    }
    release();
    await until(async () => (await rejects(T2.id)).length > 0);
    await p.waitForTimeout(600);
    check(`${n} 2 文が無くても、ファイルだけで1回届く`, (await rejects(T2.id)).length === 1 && String((await detail(T2.id)).files.map((f) => f.name)) === "取っ手.csv");
    await p.unroute(`**/api/review/${T2.id}`);

    // 3. 電波が切れた時は、訳が欄の中に残る。届いた後に返事だけが切れた時も、2つにならない
    const T3 = await make("棚板");
    await show(T3);
    await write();
    await form.locator("input:not([type=file])").fill("切れる前の頼み");
    await pickFile.setInputFiles([file("棚板.csv", "枚,3\n", "text/csv")]);
    await p.route(`**/api/review/${T3.id}`, (r) => r.abort());
    await send.click();
    const why = form.locator(".question-notice");
    await why.waitFor({ timeout: 15_000 }).catch(() => {});
    check(`${n} 3 切れると、訳が欄の中に出て、文も物も残る`, /電波/.test((await why.textContent().catch(() => "")) ?? "") && (await form.locator("input:not([type=file])").inputValue()) === "切れる前の頼み" && (await chip("棚板.csv").count()) === 1);
    check(`${n} 3 訳も「送る」も、見える所にある`, (await reachable(why)) && (await reachable(send)));
    await p.screenshot({ path: `${SP}/rj1811-${n}-cut.png` });
    await p.unroute(`**/api/review/${T3.id}`);
    await p.route(`**/api/review/${T3.id}`, async (r) => {
      await r.fetch();
      return r.abort();
    });
    await send.click();
    await toast("を続けて依頼しました").first().waitFor({ timeout: 20_000 }).catch(() => {});
    check(`${n} 3 返事だけが切れても、届いた事を確かめる。頼みは1つだけ`, (await rejects(T3.id)).length === 1 && (await detail(T3.id)).files.length === 1, String((await rejects(T3.id)).length));
    await p.unroute(`**/api/review/${T3.id}`);

    // 4. 決める事のある報告。添えたまま選択肢では返せず、外すと返せる
    const T4 = await make("色を決める", [HEAD]);
    await show(T4);
    const more = area.locator(".reply-dock-toggle", { hasText: "▴" });
    if (await more.count()) await more.click();
    await write();
    await pickFile.setInputFiles([file("色見本.csv", "色,白\n", "text/csv")]);
    await chip("色見本.csv").waitFor({ timeout: 5_000 });
    const opts = area.locator(".decision-option");
    check(`${n} 4 添えている間は、選択肢で返せない訳が出る`, (await opts.first().isDisabled()) && ((await area.textContent()) ?? "").includes("選択肢で返すと、添えた物は届きません"));
    await p.screenshot({ path: `${SP}/rj1811-${n}-pick.png` });
    await form.locator(".file-remove").click();
    check(`${n} 4 外すと、選択肢で返せる`, await opts.first().isEnabled());

    // 5. PC: 貼り付けと、引いて落とす事でも添えられる
    if (!v.phone) {
      const give = (kind, name) =>
        form.evaluate(
          (el, [k, nm]) => {
            const dt = new DataTransfer();
            dt.items.add(new File(["a,b\n"], nm, { type: "text/csv" }));
            if (k === "paste") el.querySelector("input").dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
            else for (const t of ["dragover", "drop"]) el.dispatchEvent(new DragEvent(t, { dataTransfer: dt, bubbles: true, cancelable: true }));
          },
          [kind, name]
        );
      await give("paste", "貼った物.csv");
      await give("drop", "落とした物.csv");
      await p.waitForTimeout(300);
      check(`${n} 5 貼り付けと、引いて落とす事でも、この欄に添えられる`, (await chip("貼った物.csv").count()) === 1 && (await chip("落とした物.csv").count()) === 1 && (await p.locator(".comment-box .file-chip").count()) === 0);
      await form.locator("input:not([type=file])").fill("白で、見本のとおりに");
      await form.locator("input:not([type=file])").press("Enter");
      await until(async () => (await rejects(T4.id)).length > 0);
      check(`${n} 5 Enter でも、添えた物と一緒に送れる`, (await detail(T4.id)).files.length === 2 && (await rejects(T4.id))[0].startsWith("白で、見本のとおりに"));
    }

    // 5b. 書きかけが残っているページは、開いただけでは欄まで送らない
    if (v.page) {
      const T5 = await make("書きかけ");
      await show(T5);
      await write();
      await form.locator("input:not([type=file])").fill("途中まで");
      await p.goto(`${B}/tasks/${T5.id}`);
      await form.waitFor({ timeout: 15_000 });
      await p.waitForTimeout(500);
      check(`${n} 5 書きかけは残り、開いただけで画面が下へ飛ばない`, (await form.locator("input:not([type=file])").inputValue()) === "途中まで" && (await p.evaluate(() => scrollY)) < 200, String(await p.evaluate(() => scrollY)));
    }

    // 6. 文だけの「続けて依頼する」は、今までどおり
    const T6 = await make("文だけ");
    await show(T6);
    await write();
    await form.locator("input:not([type=file])").fill("角を丸くして");
    await send.click();
    await until(async () => (await rejects(T6.id)).length > 0);
    check(`${n} 6 文だけでも送れる`, String(await rejects(T6.id)) === "角を丸くして", String(await rejects(T6.id)));
    await ctx.close();
  }
  check("例外なし", errors.length === 0, errors.join(" / "));
} catch (e) {
  fail++;
  console.log("FAIL 例外", e?.stack ?? e);
} finally {
  await browser.close();
}
console.log(fail ? `${fail} FAILED` : "ALL PASS");
process.exit(fail ? 1 : 0);
