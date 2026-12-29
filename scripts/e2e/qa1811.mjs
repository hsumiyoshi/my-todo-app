import { chromium } from "playwright-core";
import Database from "better-sqlite3";
// #1811 の2つ目: 質問に答える欄に、写真とファイルを添える。scripts/e2e/run.sh から起動する。
// 答える所は3つある: タスクの窓(とページ)・質問箱・AI の画面。どこからでも添えられるようにする
// - 選択肢を押しても、書いても、添えた物が一緒に届く(黙って落とさない)
// - 質問が2件ある時は、書いた文も添えた物も、その質問だけに付く
// - 送っている間に窓や箱を閉じても、質問が一覧から消えても、「別の所で回答された」と言わない
// - 秘書の案と同じ答えなら、添えても「案と違う」と数えない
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
const AI = "claude-code:qa1811";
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
const LONG = Array.from({ length: 30 }, (_, i) => `${i + 1}つ目の段落です。質問の説明が続きます。`).join("\n\n");
const detail = async (id) => (await req("GET", `/api/tasks/${id}`)).json;
const db = new Database(process.env.E2E_DB, { readonly: true });
const answerOf = (qid) => db.prepare("SELECT answer, answered_by FROM questions WHERE id = ?").get(qid);
const until = async (fn, ms = 15_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v || Date.now() > end) return v;
    await new Promise((ok) => setTimeout(ok, 200));
  }
};
const answered = (q) => until(() => answerOf(q.id)?.answer);
const PICK = ["白", "木の色", "その他(書いて答える)"];
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const VIEWS = [
  { name: "phone", phone: true, size: { width: 390, height: 844 } },
  { name: "small", phone: true, size: { width: 375, height: 667 } },
  { name: "pc", size: { width: 1440, height: 900 } },
  { name: "page", page: true, size: { width: 1200, height: 800 } },
];
try {
  for (const v of VIEWS) {
    const n = v.name;
    const make = async (title, ...asks) => {
      const t = (await req("POST", "/api/tasks", { title: `QA1811 ${n} ${title}`, description: "棚を直す", status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;
      await mcp("claim_task", { task_id: t.id });
      const qs = [];
      for (const [question, options] of asks) {
        await mcp("ask_human", { task_id: t.id, question: `## 何の話か\n\n棚の話です。\n\n${question}`, purpose: "棚を使えるようにする", ...(options ? { options } : {}) });
        qs.push((await req("GET", `/api/questions?task=${t.id}`)).json.questions.at(-1));
      }
      return { ...t, qs, q: qs[0] };
    };
    const ctx = await browser.newContext({ viewport: v.size, timezoneId: "Asia/Tokyo", ...(v.phone ? { isMobile: true, hasTouch: true } : {}) });
    await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
    await ctx.addInitScript(() => localStorage.setItem("todo:ios-hint-dismissed", "1"));
    const p = await ctx.newPage();
    p.on("pageerror", (e) => errors.push(`${n}: ${String(e)}`));
    await p.goto(`${B}/todo`);
    await p.waitForTimeout(500);
    const toast = (s) => p.locator(".app-toast", { hasText: s });
    /** 答える所。一番上の質問は、窓の下の端(.reply-dock)に留まる */
    const card = (q) => p.locator(".reply-dock, .detail-question").filter({ has: p.locator(`#question-free-${q.id}`) }).last();
    const parts = (form) => ({
      form,
      text: form.locator("input:not([type=file])"),
      pickFile: form.locator("input[type=file][accept*='.csv']"),
      pickPhoto: form.locator("input[type=file][accept^='image/*']"),
      send: form.locator("button[type=submit]"),
      chip: (s) => form.locator(".file-chip", { hasText: s }),
    });
    const formOf = (q) => parts(p.locator("form.question-free", { has: p.locator(`#question-free-${q.id}`) }));
    const close = async () => {
      if (!(await p.locator(".modal-overlay").count())) return;
      await p.locator(".task-modal .modal-close").click();
      await p.locator(".modal-overlay").waitFor({ state: "detached", timeout: 5_000 });
    };
    const show = async (t) => {
      if (v.page) await p.goto(`${B}/tasks/${t.id}`);
      else {
        await close();
        await p.evaluate((d) => window.dispatchEvent(new CustomEvent("todo:open-task", { detail: d })), { id: t.id });
        if (v.phone) {
          await p.locator(".ask-bar-open").tap();
          await p.waitForTimeout(1600);
        }
      }
      await p.locator(".detail-question").first().waitFor({ timeout: 15_000 });
      await p.waitForTimeout(300);
    };
    /** 見える範囲にあり、真ん中を押すとその物に当たるか */
    const reachable = (loc) =>
      loc.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return r.top >= 0 && r.bottom <= innerHeight + 0.5 && r.left >= 0 && r.right <= innerWidth + 0.5 && (at === el || el.contains(at));
      });
    const narrow = () => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

    // 1. 窓: 開いた時から答える所が開いていて、書いた文と、写真・文字・zip を一緒に送れる。担当の AI が読める
    const T1 = await make("塗り直し", [`棚の色はどちらにしますか。\n\n${LONG}`, PICK]);
    await show(T1);
    const a = formOf(T1.q);
    check(`${n} 1 開いた時から、答える欄が出ている`, (await a.form.count()) === 1);
    const btns = [a.form.locator(".photo-pick-btn", { hasText: "写真" }), a.form.locator(".file-pick-btn")];
    if (v.page) await a.send.scrollIntoViewIfNeeded();
    check(`${n} 1 「写真」と「ファイル」のボタンが出て、押せる`, (await reachable(btns[0])) && (await reachable(btns[1])) && (await reachable(a.send)) && (!v.phone || (await btns[0].boundingBox()).height >= 43.5));
    check(`${n} 1 何も書かず、何も添えていなければ、送れない`, await a.send.isDisabled());
    await p.screenshot({ path: `${SP}/qa1811-${n}-open.png` });
    if (v.phone) {
      const kb = v.size.height > 700 ? 336 : 260;
      await a.text.tap();
      await p.evaluate((h) => document.documentElement.style.setProperty("--kb-inset", `${h}px`), kb);
      await p.waitForTimeout(400);
      check(`${n} 1 キーボードが出ても、書く欄と「送る」が見える`, (await a.send.evaluate((el, h) => el.getBoundingClientRect().bottom <= innerHeight - h, kb)) && (await reachable(a.send)) && (await reachable(a.text)));
      await p.screenshot({ path: `${SP}/qa1811-${n}-kb.png` });
      await p.evaluate(() => document.documentElement.style.removeProperty("--kb-inset"));
      await p.waitForTimeout(300);
    }
    await a.text.fill("見本の色に近い方で");
    await a.pickFile.setInputFiles([file("寸法.csv", "場所,幅\n上,60\n", "text/csv"), file("図面.zip", ZIP, "application/zip")]);
    await a.pickPhoto.setInputFiles([{ name: "棚.png", mimeType: "image/png", buffer: await p.screenshot() }]);
    await a.form.locator(".photo-picks-thumbs li").first().waitFor({ timeout: 8_000 }).catch(() => {});
    check(`${n} 1 選んだ物が並び、「送る」が見える所にある。横にはみ出さない`, (await a.chip("寸法.csv").count()) === 1 && (await a.chip("図面.zip").count()) === 1 && (await a.form.locator(".photo-picks-thumbs li").count()) === 1 && (await reachable(a.send)) && (await narrow()));
    await p.screenshot({ path: `${SP}/qa1811-${n}-picked.png` });
    await a.send.click();
    await toast("質問に答えました").first().waitFor({ timeout: 15_000 }).catch(() => {});
    check(`${n} 1 知らせに、添えた数が出る`, /写真 1枚・ファイル 2個を添えた/.test((await toast("質問に答えました").first().textContent().catch(() => "")) ?? ""));
    const said = await answered(T1.q);
    check(`${n} 1 答えに、添えた物の案内が付く`, !!said && said.startsWith("見本の色に近い方で") && /get_files/.test(said) && /get_attachments/.test(said), said);
    check(`${n} 1 タスクが担当の AI に戻る`, (await detail(T1.id)).task.status !== "waiting", (await detail(T1.id)).task.status);
    const mine = JSON.parse((await mcp("start_session", {}))[0].text);
    check(`${n} 1 担当の AI の「答えが来た」に、文が出る`, JSON.stringify(mine).includes("見本の色に近い方で"));
    check(`${n} 1 担当の AI が、ファイルと写真を読める`, JSON.stringify(await mcp("get_files", { task_id: T1.id, from: 1 })).includes("上,60") && (await mcp("get_attachments", { task_id: T1.id })).some((c) => c.type === "image"));
    await p.waitForTimeout(500);
    check(`${n} 1 答えた質問は消え、「別の所で回答」とは言わない`, (await p.locator(`#question-free-${T1.q.id}`).count()) === 0 && !/別の(所|場所)で/.test((await p.locator("body").textContent()) ?? ""));

    // 2. 選択肢を押しても、添えた物が一緒に届く。押す前に、一緒に送る事が見える
    const T2 = await make("取っ手", ["取っ手の色はどちらにしますか", PICK]);
    await show(T2);
    const b = formOf(T2.q);
    check(`${n} 2 前の質問に添えた物と、書いた文は残っていない`, (await b.form.locator(".file-chip").count()) === 0 && (await b.text.inputValue()) === "");
    await b.pickFile.setInputFiles([file("道具.exe", "MZ")]);
    await p.waitForTimeout(300);
    check(`${n} 2 受け取れない種類は、欄の中で断る`, /道具\.exe/.test(String(await b.form.locator(".photo-picks-error").allTextContents())) && (await b.send.isDisabled()));
    await b.pickFile.setInputFiles([file("取っ手.csv", "色,黒\n", "text/csv")]);
    await b.chip("取っ手.csv").waitFor({ timeout: 5_000 });
    const opt = (q, s) => card(q).locator(".question-option", { hasText: s });
    await opt(T2.q, "木の色").click();
    const confirm = (await opt(T2.q, "木の色").locator(".option-confirm").textContent()) ?? "";
    check(`${n} 2 選択肢を1回押すと、添えた物も一緒に送ると出る`, confirm.includes("もう一度押して確定") && confirm.includes("ファイル 1個も一緒に送る"), confirm);
    await p.screenshot({ path: `${SP}/qa1811-${n}-option.png` });
    await opt(T2.q, "木の色").click();
    const s2 = (await answered(T2.q)) ?? "";
    check(`${n} 2 選択肢と、添えた物が一緒に届く`, s2.startsWith("木の色\n") && /get_files/.test(s2) && String((await detail(T2.id)).files.map((f) => f.name)) === "取っ手.csv", s2);

    // 3. 質問が2件。書いた文と添えた物は、その質問だけに付く
    const T3 = await make("棚板", ["棚板は何枚にしますか"], ["釘は何本にしますか"]);
    await show(T3);
    const [q1, q2] = T3.qs;
    const c1 = formOf(q1);
    const c2 = formOf(q2);
    await c2.text.fill("20本");
    await c2.pickFile.setInputFiles([file("釘.csv", "本,20\n", "text/csv")]);
    await c2.chip("釘.csv").waitFor({ timeout: 5_000 });
    check(`${n} 3 2件目に書いた文と添えた物は、1件目の欄に出ない`, (await c1.text.inputValue()) === "" && (await c1.form.locator(".file-chip").count()) === 0);
    await c1.text.fill("3枚");
    await c1.send.click();
    await answered(q1);
    await p.locator(`#question-free-${q1.id}`).waitFor({ state: "detached", timeout: 8_000 }).catch(() => {});
    check(`${n} 3 1件目に答えても、2件目の文と物は残る`, answerOf(q1.id).answer === "3枚" && (await c2.text.inputValue()) === "20本" && (await c2.chip("釘.csv").count()) === 1, JSON.stringify(answerOf(q1.id)));
    await c2.send.click();
    const s3 = (await answered(q2)) ?? "";
    check(`${n} 3 2件目に、添えた物が届く`, s3.startsWith("20本\n") && (await detail(T3.id)).files.length === 1, s3);

    // 4. 送っている間は押せず、窓を閉じて開き直しても、もう一度は送れない。電波が切れても、2つにならない
    const T4 = await make("脚", ["脚の高さはどうしますか", PICK]);
    await show(T4);
    const d = formOf(T4.q);
    const url = `**/api/questions/${T4.q.id}/answer`;
    await d.text.fill("30センチ");
    await d.pickFile.setInputFiles([file("脚.csv", "高さ,30\n", "text/csv")]);
    await p.route(url, (r) => r.abort());
    await d.send.click();
    const why = d.form.locator(".question-notice");
    await why.waitFor({ timeout: 15_000 }).catch(() => {});
    check(`${n} 4 切れると、訳が欄の中に出て、文も物も残る`, /電波/.test((await why.textContent().catch(() => "")) ?? "") && (await d.text.inputValue()) === "30センチ" && (await d.chip("脚.csv").count()) === 1 && (await reachable(d.send)));
    await p.screenshot({ path: `${SP}/qa1811-${n}-cut.png` });
    await p.unroute(url);
    let release = null;
    let early = "";
    const gate = new Promise((r) => (release = r));
    // 届いた後、返事が来るまでの間に、画面が質問を読み直す。その後に、返事だけが切れる
    await p.route(url, async (r) => {
      await gate;
      await r.fetch();
      await p.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await p.waitForTimeout(700);
      const seen = (await p.locator("body").textContent()) ?? "";
      await r.abort();
      early = seen;
    });
    await d.send.click();
    await p.waitForTimeout(400);
    const locked = await d.form.evaluate((el) => [el.querySelector("input:not([type=file])").readOnly, [...el.querySelectorAll("button")].every((x) => x.disabled), el.querySelector("[type=submit]").textContent]);
    check(`${n} 4 送っている間は、書き足せず、押し直せない。選択肢も押せない`, locked[0] && locked[1] && /送信中/.test(locked[2]) && (await opt(T4.q, "木の色").isDisabled()), JSON.stringify(locked));
    if (!v.page) {
      await show(T4);
      check(`${n} 4 窓を閉じて開き直すと、送っている途中だと分かり、押せない`, ((await d.form.textContent()) ?? "").includes("前に押した分を送っています") && (await d.send.isDisabled()) && (await opt(T4.q, "木の色").isDisabled()));
    }
    release();
    const s4 = (await answered(T4.q)) ?? "";
    await until(() => early);
    await p.locator(`#question-free-${T4.q.id}`).waitFor({ state: "detached", timeout: 20_000 }).catch(() => {});
    await p.waitForTimeout(400);
    const replies = (await detail(T4.id)).activity.filter((x) => x.action === "comment" && JSON.parse(x.detail).kind === "answer");
    check(`${n} 4 返事だけが切れても、答えは1つ。質問は消える`, s4.startsWith("30センチ\n") && replies.length === 1 && (await detail(T4.id)).files.length === 1 && (await p.locator(`#question-free-${T4.q.id}`).count()) === 0, `${s4} ${replies.length}`);
    check(`${n} 4 自分の答えを「別の所で回答」と言わない`, !!early && !/別の(所|場所)で/.test(early + ((await p.locator("body").textContent()) ?? "")));
    await p.unroute(url);

    // 5. 書いて答える選択肢は、書かずに物だけを添えても送れる
    const T5 = await make("扉", ["扉は付けますか", PICK]);
    await show(T5);
    const e = formOf(T5.q);
    await opt(T5.q, "書いて答える").click();
    await e.pickFile.setInputFiles([file("扉.csv", "枚,2\n", "text/csv")]);
    await e.chip("扉.csv").waitFor({ timeout: 5_000 });
    await e.send.click();
    const s5 = (await answered(T5.q)) ?? "";
    check(`${n} 5 書いて答える選択肢と、添えた物が一緒に届く`, s5.startsWith("その他(書いて答える)\n") && /get_files/.test(s5), s5);

    // 5b. 選択肢を1回押しただけで「送る」を押しても、選択肢が落ちない。送れなかった後の押し直しでも同じ
    const T5b = await make("天板", ["天板はどうしますか", PICK]);
    await show(T5b);
    const eb = formOf(T5b.q);
    await eb.pickFile.setInputFiles([file("天板.csv", "枚,1\n", "text/csv")]);
    await eb.chip("天板.csv").waitFor({ timeout: 5_000 });
    await opt(T5b.q, "木の色").click();
    const url5 = `**/api/questions/${T5b.q.id}/answer`;
    await p.route(url5, (r) => r.abort());
    await opt(T5b.q, "木の色").click();
    await eb.form.locator(".question-notice").waitFor({ timeout: 15_000 }).catch(() => {});
    check(`${n} 5b 送れなかった後も、選んだ選択肢が残る`, /selected/.test((await opt(T5b.q, "木の色").getAttribute("class")) ?? "") && answerOf(T5b.q.id).answer === null);
    await p.unroute(url5);
    await eb.send.click();
    const s5b = (await answered(T5b.q)) ?? "";
    check(`${n} 5b 「送る」で、選んだ選択肢と物が一緒に届く`, s5b.startsWith("木の色\n") && /get_files/.test(s5b), s5b);

    // 5c. 写真を縮めている間に、もう1枚選ぶ。両方が並ぶまで送れない
    const T5c = await make("引き手", ["引き手はどうしますか"]);
    await show(T5c);
    const ec = formOf(T5c.q);
    const shot = await p.screenshot();
    await p.evaluate(() => {
      const real = HTMLCanvasElement.prototype.toBlob;
      let first = true;
      HTMLCanvasElement.prototype.toBlob = function (cb, ...rest) {
        const slow = first;
        first = false;
        return real.call(this, (b) => (slow ? setTimeout(() => cb(b), 2500) : cb(b)), ...rest);
      };
    });
    await ec.pickPhoto.setInputFiles([{ name: "1枚目.png", mimeType: "image/png", buffer: shot }]);
    await p.waitForTimeout(150);
    await ec.pickFile.setInputFiles([{ name: "2枚目.png", mimeType: "image/png", buffer: shot }]);
    const thumbs = ec.form.locator(".photo-picks-thumbs li");
    await thumbs.first().waitFor({ timeout: 8_000 });
    check(`${n} 5c 1枚目を縮めている間は、2枚目が並んでも送れない`, (await thumbs.count()) === 1 && (await ec.send.isDisabled()), `${await thumbs.count()}`);
    await until(async () => (await thumbs.count()) === 2, 6_000);
    check(`${n} 5c 2枚とも並ぶと、送れる`, (await thumbs.count()) === 2 && (await ec.send.isEnabled()));
    await ec.send.click();
    check(`${n} 5c 2枚とも届く`, /写真 2枚/.test((await answered(T5c.q)) ?? ""), answerOf(T5c.q.id)?.answer);

    // 5d. 「Archive する」を送っている間に、窓を閉じて別のタスクを開く。別のタスクの窓は閉じない
    if (!v.page) {
      const T5d = await make("やめる棚", ["この棚は続けますか", ["Archive する", "続ける"]]);
      const other = await make("別の棚", ["別の棚の色はどうしますか"]);
      await show(T5d);
      const ed = formOf(T5d.q);
      await ed.pickFile.setInputFiles([file("訳.csv", "訳,古い\n", "text/csv")]);
      await ed.chip("訳.csv").waitFor({ timeout: 5_000 });
      let pass = null;
      const held = new Promise((r) => (pass = r));
      await p.route(`**/api/questions/${T5d.q.id}/answer`, async (r) => {
        await held;
        return r.continue();
      });
      await opt(T5d.q, "Archive する").click();
      await opt(T5d.q, "Archive する").click();
      await p.waitForTimeout(300);
      await show(other);
      pass();
      await until(async () => (await detail(T5d.id)).task.status === "archived");
      await toast("Archive しました").first().waitFor({ timeout: 8_000 }).catch(() => {});
      check(`${n} 5d 知らせが出て、後から開いた別のタスクの窓は開いたまま`, (await toast(`#${T5d.seq} を Archive しました`).count()) >= 1 && (await formOf(other.q).form.count()) === 1);
      await p.unroute(`**/api/questions/${T5d.q.id}/answer`);
    }

    // 6. 文だけ・選択肢だけの答えは、今までどおり
    const T6 = await make("文だけ", ["ねじは何本にしますか", PICK], ["板の厚さはどうしますか"]);
    await show(T6);
    await opt(T6.qs[0], "白").click();
    await opt(T6.qs[0], "白").click();
    await answered(T6.qs[0]);
    await formOf(T6.qs[1]).text.waitFor();
    await p.locator(`#question-free-${T6.qs[0].id}`).waitFor({ state: "detached", timeout: 8_000 }).catch(() => {});
    await formOf(T6.qs[1]).text.fill("2センチ");
    await formOf(T6.qs[1]).text.press("Enter");
    check(`${n} 6 選択肢だけ・文だけの答えは、今までどおり`, (await answered(T6.qs[1])) === "2センチ" && answerOf(T6.qs[0].id).answer === "白", JSON.stringify([answerOf(T6.qs[0].id), answerOf(T6.qs[1].id)]));
    if (!v.page) await close();

    // 7. 質問箱。書いても、選択肢でも添えられる。添えた物は質問ごとに持ち、閉じている間に送り終えても知らせが出る
    if (!v.page) {
      const T7 = await make("箱で答える", [`引き出しは付けますか。\n\n${LONG}`, PICK]);
      const T8 = await make("箱で答える2", ["鍵は付けますか", PICK]);
      const panel = p.locator(".bell-panel.question-panel");
      const bell = parts(panel.locator("form.question-free"));
      const openBell = async (t) => {
        await p.goto(`${B}/todo?q=${t.q.id}`);
        await panel.locator(".question-task", { hasText: t.title }).waitFor({ timeout: 10_000 });
        await p.waitForTimeout(300);
      };
      await openBell(T7);
      check(`${n} 7 質問箱にも「写真」と「ファイル」のボタンが出る`, (await bell.form.locator(".photo-pick-btn", { hasText: "写真" }).count()) === 1 && (await bell.form.locator(".file-pick-btn").count()) === 1);
      await bell.pickFile.setInputFiles([file("引き出し.csv", "段,2\n", "text/csv"), file("図面.zip", ZIP, "application/zip")]);
      await bell.pickPhoto.setInputFiles([{ name: "箱.png", mimeType: "image/png", buffer: await p.screenshot() }]);
      await bell.form.locator(".photo-picks-thumbs li").first().waitFor({ timeout: 8_000 }).catch(() => {});
      check(`${n} 7 添えると、「送る」が見える所にある。横にはみ出さない`, (await bell.chip("引き出し.csv").count()) === 1 && (await reachable(bell.send)) && (await narrow()));
      await p.screenshot({ path: `${SP}/qa1811-${n}-bell.png` });
      if (v.phone) {
        const kb = v.size.height > 700 ? 336 : 260;
        await bell.text.tap();
        await p.evaluate((h) => document.documentElement.style.setProperty("--kb-inset", `${h}px`), kb);
        await p.waitForTimeout(400);
        check(`${n} 7 キーボードが出ても、書く欄と「送る」が見える`, (await bell.send.evaluate((el, h) => el.getBoundingClientRect().bottom <= innerHeight - h, kb)) && (await reachable(bell.send)));
        await p.screenshot({ path: `${SP}/qa1811-${n}-bell-kb.png` });
        await p.evaluate(() => document.documentElement.style.removeProperty("--kb-inset"));
        await p.waitForTimeout(400);
      }
      // 別の質問へ移って、戻る
      await bell.text.fill("2つ付ける");
      // スマホでは、書いている間は一覧をたたむ
      await bell.text.blur();
      await p.waitForTimeout(400);
      await panel.locator(".question-list-item", { hasText: `#${T8.seq}` }).click();
      await panel.locator(".question-task", { hasText: T8.title }).waitFor({ timeout: 5_000 });
      // 文は、質問が替わった後に入れ替わる。混んだ時は、1コマ早く読んでしまう
      await until(async () => (await bell.text.inputValue()) === "", 3_000);
      check(`${n} 7 別の質問の欄には、添えた物も文も出ない`, (await bell.form.locator(".file-chip").count()) === 0 && (await bell.text.inputValue()) === "");
      await panel.locator(".question-list-item", { hasText: `#${T7.seq}` }).click();
      await panel.locator(".question-task", { hasText: T7.title }).waitFor({ timeout: 5_000 });
      check(`${n} 7 戻ると、添えた物も文も残っている`, (await bell.form.locator(".file-chip").count()) === 2 && (await bell.form.locator(".photo-picks-thumbs li").count()) === 1 && (await bell.text.inputValue()) === "2つ付ける");
      await bell.send.click();
      const s7 = (await answered(T7.q)) ?? "";
      await panel.locator(".question-answered").waitFor({ timeout: 8_000 }).catch(() => {});
      check(`${n} 7 質問箱から、文と添えた物が一緒に届く`, s7.startsWith("2つ付ける\n") && /get_files/.test(s7) && /get_attachments/.test(s7) && ((await panel.locator(".question-answered").textContent().catch(() => "")) ?? "").includes(`#${T7.seq} に回答しました`), s7);
      // 選択肢。送っている間に箱を閉じる
      await openBell(T8);
      await bell.pickFile.setInputFiles([file("鍵.csv", "個,1\n", "text/csv")]);
      await bell.chip("鍵.csv").waitFor({ timeout: 5_000 });
      const bopt = panel.locator(".question-option", { hasText: "木の色" });
      await bopt.click();
      check(`${n} 7 質問箱でも、添えた物も一緒に送ると出る`, ((await bopt.textContent()) ?? "").includes("ファイル 1個も一緒に送る"));
      let go = null;
      const wait = new Promise((r) => (go = r));
      await p.route(`**/api/questions/${T8.q.id}/answer`, async (r) => {
        await wait;
        return r.continue();
      });
      await bopt.click();
      await p.waitForTimeout(300);
      check(`${n} 7 送っている間は、押し直せない`, (await bopt.isDisabled()) && (await bell.send.isDisabled()) && /送信中/.test((await bell.send.textContent()) ?? ""));
      await p.locator(".attention-close").click();
      go();
      const s8 = (await answered(T8.q)) ?? "";
      await toast(`#${T8.seq} の質問に答えました`).first().waitFor({ timeout: 8_000 }).catch(() => {});
      check(`${n} 7 箱を閉じている間に送り終えると、知らせが出る。選択肢と物が一緒に届く`, s8.startsWith("木の色\n") && (await toast(`#${T8.seq} の質問に答えました(ファイル 1個を添えた)`).count()) >= 1, s8);
      await p.unroute(`**/api/questions/${T8.q.id}/answer`);

      // 7b. 質問箱でも、選んだ選択肢が落ちない。添えた物がサーバーの空きに入らない間は、押しても黙らない
      const T7b = await make("箱で答える3", ["棚の幅はどうしますか", PICK]);
      await openBell(T7b);
      const o2 = panel.locator(".question-option", { hasText: "木の色" });
      await p.route("**/api/files/uploads", (r) => (r.request().method() === "GET" ? r.fulfill({ json: { room: 1_000 } }) : r.continue()));
      await bell.pickFile.setInputFiles([...[1, 2, 3, 4, 5].map((i) => file(`幅${i}.csv`, "幅,60\n", "text/csv")), file("材料.zip", "PK\u0003\u0004".padEnd(5_000, "a"), "application/zip")]);
      await bell.chip("材料.zip").waitFor({ timeout: 5_000 });
      await until(() => bell.send.isDisabled(), 5_000);
      check(`${n} 7b 空きに入らない間は、選択肢も「送る」も押せない`, (await o2.isDisabled()) && (await bell.send.isDisabled()));
      if (!v.phone) {
        await p.evaluate(() => document.activeElement?.blur?.());
        await p.keyboard.press("2");
        await p.keyboard.press("2");
        await p.waitForTimeout(300);
        const box = await o2.boundingBox();
        check(`${n} 7b 選んだ選択肢の字が、縦1列に潰れない`, box.height <= 56, JSON.stringify(box));
        check(`${n} 7b キーで確定しても、まだ送っていないと出て、選んだ物が残る`, ((await panel.textContent()) ?? "").includes("まだ送っていません") && /selected/.test((await o2.getAttribute("class")) ?? "") && answerOf(T7b.q.id).answer === null);
        await p.screenshot({ path: `${SP}/qa1811-${n}-bell-held.png` });
        const x = bell.chip("材料.zip").locator("button").last();
        await x.focus();
        await p.keyboard.press("Enter");
        await p.waitForTimeout(500);
        check(`${n} 7b × で Enter を押すと、外れるだけで、答えは送らない`, (await bell.form.locator(".file-chip").count()) === 5 && answerOf(T7b.q.id).answer === null && !((await panel.textContent()) ?? "").includes("まだ送っていません"));
      } else {
        await bell.chip("材料.zip").locator("button").last().click();
        await o2.click();
      }
      await p.route(`**/api/questions/${T7b.q.id}/answer`, (r) => r.abort());
      await o2.click();
      await bell.form.locator(".question-notice").waitFor({ timeout: 15_000 }).catch(() => {});
      check(`${n} 7b 送れなかった後も、選んだ選択肢が残る`, /selected/.test((await o2.getAttribute("class")) ?? ""));
      await p.unroute(`**/api/questions/${T7b.q.id}/answer`);
      await p.unroute("**/api/files/uploads");
      await bell.send.click();
      const s7b = (await answered(T7b.q)) ?? "";
      check(`${n} 7b 質問箱の「送る」で、選択肢と物が一緒に届く`, s7b.startsWith("木の色\n") && /ファイル 5個/.test(s7b), s7b);

      // 8. AI の画面の、書いて答える選択肢
      const T9 = await make("画面で書く", ["金具はどれにしますか", PICK]);
      await p.goto(`${B}/ai?task=${T9.id}`);
      const th = p.locator(`#ai-thread-${T9.id}`);
      await th.waitFor({ timeout: 10_000 });
      await th.locator(".ai-options button", { hasText: "書いて答える" }).click();
      const box = th.locator(".ai-writein");
      await box.locator("input[type=file][accept*='.csv']").setInputFiles([file("金具.csv", "型,L\n", "text/csv")]);
      await box.locator(".file-chip", { hasText: "金具.csv" }).waitFor({ timeout: 5_000 }).catch(() => {});
      await p.screenshot({ path: `${SP}/qa1811-${n}-ai.png` });
      await box.getByRole("button", { name: "選び直す" }).click();
      await th.locator(".ai-options button", { hasText: "書いて答える" }).click();
      check(`${n} 8 選び直すと、添えた物は外れる`, (await box.locator(".file-chip").count()) === 0);
      await box.locator("textarea").fill("L字の物");
      await box.locator("input[type=file][accept*='.csv']").setInputFiles([file("金具.csv", "型,L\n", "text/csv")]);
      await box.locator(".file-chip", { hasText: "金具.csv" }).waitFor({ timeout: 5_000 }).catch(() => {});
      await box.getByRole("button", { name: "送る" }).click();
      const s9 = (await answered(T9.q)) ?? "";
      check(`${n} 8 AI の画面の「書いて答える」にも、添えた物が一緒に届く`, s9.startsWith("その他(書いて答える)\nL字の物\n") && /get_files/.test(s9), s9);
    }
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
