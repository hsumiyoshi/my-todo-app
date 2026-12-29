import { chromium } from "playwright-core";
// #1794 の2つ目: コメントに、動画・zip・音声・Word を添える。scripts/e2e/run.sh から起動する
// - 動画を選ぶと、端末が場面の絵を作る。送ると、少しずつ届き、その場で再生できる
// - zip は中の名前と大きさが見える。Word は保存に案内する
// - 担当の AI は、場面の絵・zip の一覧・中身を get_files で受け取れる
// - 電波が切れたら、自分で送り直す。だめな時は止まり、もう一度押すと続きから送る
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
const files = async (args) => {
  const raw = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": BIZ, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_files", arguments: args } }),
  }).then((r) => r.text());
  return JSON.parse(raw.split("\n").find((l) => l.startsWith("data:")).slice(5)).result.content;
};

/** 縮めない zip */
function zip(entries) {
  const [heads, dir] = [[], []];
  let at = 0;
  for (const [n, body] of entries) {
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
    c.writeUInt32LE(at, 42);
    heads.push(l, name, body);
    dir.push(c, name);
    at += 30 + name.length + body.length;
  }
  const d = Buffer.concat(dir);
  const e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0);
  e.writeUInt16LE(entries.length, 10);
  e.writeUInt32LE(d.length, 12);
  e.writeUInt32LE(at, 16);
  return Buffer.concat([...heads, d, e]);
}
/** 0.5秒の音 */
function wav() {
  const n = 4000;
  const b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24);
  b.writeUInt32LE(16000, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(i / 5) * 9000), 44 + i * 2);
  return b;
}
const ZIP = zip([["書類/寸法.txt", Buffer.from("幅60")], ["書類/とても長い名前のファイル とても長い名前のファイル とても長い名前のファイル.csv", Buffer.from("a,b")]]);
const DOCX = zip([["[Content_Types].xml", Buffer.from("<x/>")], ["word/document.xml", Buffer.from("<x/>")]]);
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(3000, 7)]);
const NOISE = Buffer.from(Array.from({ length: 4_900_000 }, (_, i) => (i * 7919) & 255));
const BIGZIP = zip([["大きい.bin", NOISE]]);
let PNG = null;
const file = (name, buffer, mimeType = "") => ({ name, mimeType, buffer });

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  // 3つの場面のある、3秒の動画を、画面で録って作る
  const maker = await browser.newPage();
  const WEBM = Buffer.from(
    await maker.evaluate(async () => {
      const c = document.createElement("canvas");
      c.width = 320;
      c.height = 480;
      const g = c.getContext("2d");
      const rec = new MediaRecorder(c.captureStream(20), { mimeType: "video/webm;codecs=vp8" });
      const parts = [];
      rec.ondataavailable = (e) => parts.push(e.data);
      const t0 = performance.now();
      const id = setInterval(() => {
        const n = Math.min(2, Math.floor((performance.now() - t0) / 1000));
        g.fillStyle = ["#c33", "#3a3", "#33c"][n];
        g.fillRect(0, 0, 320, 480);
        g.fillStyle = "#fff";
        g.font = "64px sans-serif";
        g.fillText(`場面${n + 1}`, 60, 200);
      }, 40);
      rec.start();
      await new Promise((r) => setTimeout(r, 3000));
      rec.stop();
      await new Promise((r) => (rec.onstop = r));
      clearInterval(id);
      const buf = new Uint8Array(await new Blob(parts).arrayBuffer());
      let s = "";
      for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192));
      return btoa(s);
    }),
    "base64"
  );
  await maker.setContent('<div style="font-size:40px;background:linear-gradient(#c33,#33c)">棚の板 棚の板 棚の板 棚の板</div>');
  PNG = await maker.screenshot({ clip: { x: 0, y: 0, width: 200, height: 200 } });
  await maker.close();
  check("0 試しの動画を作れた", WEBM.length > 3000, String(WEBM.length));

  for (const [name, viewport] of [["pc", { width: 1280, height: 900 }], ["phone", { width: 390, height: 844 }]]) {
    const t = (await req("POST", "/api/tasks", { title: `MV1794 ${name} 棚を直す`, status: "todo", assigneeType: "ai", assigneeId: BIZ })).json.task;
    const ctx = await browser.newContext({ viewport, timezoneId: "Asia/Tokyo", ...(name === "phone" ? { isMobile: true, hasTouch: true } : {}) });
    await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
    const p = await ctx.newPage();
    p.on("pageerror", (e) => errors.push(`${name}: ${String(e)}`));
    const fresh = async () => {
      await p.goto(`${B}/tasks/${t.id}`);
      await p.locator(".comment-box textarea").first().waitFor({ timeout: 15_000 });
      await p.locator(".send-note").first().waitFor();
      await p.waitForTimeout(700);
    };
    await fresh();
    const box = p.locator(".comment-box textarea").first();
    await box.click();
    const picker = p.locator(".comment-box input[type=file][accept*='.csv']");
    const picked = p.locator(".comment-box .file-chip");
    const note = p.locator(".comment-box .file-note");
    const sendBtn = p.locator(".send-btn");
    const wide = () => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    const chips = p.locator(".comment-files .file-chip");
    const chip = (text) => p.locator(".comment-files", { hasText: text }).first().locator(".file-chip", { hasText: text });

    // 1. 選ぶ。動画は、場面の絵を作るまで送れない
    await box.fill("動きがおかしい所を見て");
    await picker.setInputFiles([file("動き.webm", WEBM, "video/webm"), file("材料.zip", ZIP, "application/zip"), file("依頼.docx", DOCX)]);
    const early = await sendBtn.isDisabled();
    await p.locator(".comment-box .file-note", { hasText: "場面の絵 3枚も一緒に送ります" }).waitFor({ timeout: 20_000 }).catch(() => {});
    check(`${name} 1 3つ並び、場面の絵ができるまで待つ`, (await picked.count()) === 3 && early && !(await sendBtn.isDisabled()) && /場面の絵 3枚/.test(String(await note.allTextContents())), String(await note.allTextContents()));
    check(`${name} 1 動画の長さが出て、横にはみ出さない`, /・0:03/.test(await picked.first().textContent()) && (await wide()) <= 0, await picked.first().textContent());
    await p.screenshot({ path: `${SP}/mv1794-${name}-pick.png` });

    // 2. 送る
    await sendBtn.click();
    await chips.nth(2).waitFor({ timeout: 20_000 }).catch(() => {});
    check(`${name} 2 種類・大きさ・長さの札が付く`, (await chips.count()) === 3 && /動画動き\.webm\d+KB・0:03/.test(await chips.first().textContent()) && /zip材料\.zip/.test(await chips.nth(1).textContent()) && /Word依頼\.docx/.test(await chips.nth(2).textContent()), String(await chips.allTextContents()));
    check(`${name} 2 欄は空に戻る`, (await box.inputValue()) === "" && (await picked.count()) === 0 && (await sendBtn.textContent()) === "送る");

    // 3. 動画は、その場で再生でき、好きな所へ飛べる
    const ranges = [];
    p.on("response", (r) => r.url().includes("/api/files/") && ranges.push([r.status(), r.request().headers().range ?? ""]));
    await chip("動き.webm").locator(".file-open").click();
    const v = p.locator(".file-video");
    await v.waitFor();
    const played = await v
      .evaluate(async (el) => {
        el.muted = true;
        await el.play();
        await new Promise((r) => setTimeout(r, 700));
        const moved = el.currentTime;
        el.pause();
        const box = el.getBoundingClientRect();
        return { moved, w: Math.round(box.width), h: Math.round(box.height), right: Math.round(box.right), poster: el.poster };
      })
      .catch((e) => ({ error: String(e) }));
    check(`${name} 3 その場で再生できる`, played.moved > 0.2, JSON.stringify(played));
    check(`${name} 3 縦の動画も、画面に収まる`, played.h <= viewport.height * 0.6 + 1 && played.right <= viewport.width && (await wide()) <= 0, JSON.stringify(played));
    const poster = await p.evaluate(async (u) => {
      const r = await fetch(u);
      const img = await createImageBitmap(await r.blob());
      return `${r.status} ${r.headers.get("content-type")} ${img.width}x${img.height}`;
    }, played.poster);
    check(`${name} 3 再生の前に、1枚目の場面が見える`, poster === "200 image/jpeg 320x480", poster);
    check(`${name} 3 頼まれた所だけを返している`, ranges.some(([s, r]) => s === 206 && r.startsWith("bytes=")), JSON.stringify(ranges));
    await p.screenshot({ path: `${SP}/mv1794-${name}-video.png` });

    // 4. zip は中の名前と大きさ、Word は保存への案内
    await chip("材料.zip").locator(".file-open").click();
    const list = p.locator(".file-zip");
    await list.locator("li").first().waitFor({ timeout: 8_000 }).catch(() => {});
    check(`${name} 4 zip の中が見える。動画は閉じる`, /中のファイル 2個/.test(await list.textContent()) && (await list.locator("li").first().textContent()) === "書類/寸法.txt1KB" && (await v.count()) === 0 && (await wide()) <= 0, await list.textContent());
    await p.screenshot({ path: `${SP}/mv1794-${name}-zip.png` });
    await chip("依頼.docx").locator(".file-open").click();
    check(`${name} 4 Word は、保存から開くと案内する`, /「保存」を押して、Word など/.test(String(await p.locator(".comment-files .file-note").allTextContents())));

    // 5. 担当の AI が受け取る
    const rows = JSON.parse((await files({ task_id: t.id }))[0].text).files;
    const seen = await files({ task_id: t.id, from: rows.find((r) => r.kind === "動画").from });
    const head = JSON.parse(seen[0].text);
    const shots = seen.filter((c) => c.type === "image");
    check(`${name} 5 AI に、時刻つきの場面の絵が届く`, shots.length === 3 && head.scenes.length === 3 && head.length === "0:03", JSON.stringify(head.scenes));
    // 絵の色で、別の場面だと確かめる
    const colors = await p.evaluate(async (list) => {
      const out = [];
      for (const b64 of list) {
        const img = new Image();
        img.src = `data:image/jpeg;base64,${b64}`;
        await img.decode();
        const c = document.createElement("canvas");
        c.width = c.height = 1;
        c.getContext("2d").drawImage(img, 5, 5, 1, 1, 0, 0, 1, 1);
        const d = c.getContext("2d").getImageData(0, 0, 1, 1).data;
        out.push(["赤", "緑", "青"][[d[0], d[1], d[2]].indexOf(Math.max(d[0], d[1], d[2]))]);
      }
      return out;
    }, shots.map((s) => s.data));
    check(`${name} 5 絵は、赤・緑・青の場面を順に写す`, colors.join("") === "赤緑青", colors.join(""));
    const whole = await files({ task_id: t.id, from: rows.find((r) => r.kind === "動画").from, part: 1 });
    const z = await files({ task_id: t.id, from: rows.find((r) => r.kind === "zip").from });
    check(`${name} 5 動画と zip の中身が、欠けずに届く`, Buffer.from(whole[1].resource.blob, "base64").equals(WEBM) && Buffer.from(z[1].resource.blob, "base64").equals(ZIP) && JSON.parse(z[0].text).zip.entries[0].name === "書類/寸法.txt");

    if (name === "pc") {
      // 5b. 名前に末尾の無い動画(Android の写真の窓が渡す事がある)も、動画として並ぶ
      await picker.setInputFiles([file("1000001234", WEBM, "video/webm")]);
      await p.locator(".comment-box .file-note", { hasText: "場面の絵" }).waitFor({ timeout: 20_000 }).catch(() => {});
      check("pc 5b 末尾の無い動画に、種類を付ける", /^1000001234\.webm/.test(await picked.first().textContent()), await picked.first().textContent());
      await picked.first().locator(".file-remove").click();
      // 6. この端末で開けない動画: 絵は無いと知らせ、送れる。再生できない時は保存に案内する。音声はその場で聞ける
      await picker.setInputFiles([file("別の形.mp4", MP4, "video/mp4"), file("説明.wav", wav(), "audio/wav")]);
      await p.locator(".comment-box .file-note", { hasText: "場面の絵は作れませんでした" }).waitFor({ timeout: 30_000 }).catch(() => {});
      check("pc 6 絵が作れない時は、そう知らせる", /作れませんでした。動画はこのまま送れます/.test(String(await note.allTextContents())), String(await note.allTextContents()));
      await sendBtn.click();
      await chip("別の形.mp4").waitFor({ timeout: 20_000 }).catch(() => {});
      await chip("別の形.mp4").locator(".file-open").click();
      await p.locator(".comment-files .file-note", { hasText: "この端末では再生できない" }).waitFor({ timeout: 8_000 }).catch(() => {});
      check("pc 6 再生できない時は、保存に案内する", (await p.locator(".comment-files .file-note", { hasText: "この端末では再生できない" }).count()) === 1);
      await chip("説明.wav").locator(".file-open").click();
      const sound = await p.locator(".file-audio").evaluate((el) => new Promise((r) => (el.readyState >= 1 ? r(el.duration) : ((el.onloadedmetadata = () => r(el.duration)), setTimeout(() => r(-1), 5000)))));
      check("pc 6 音声は、その場で聞ける", Math.abs(sound - 0.5) < 0.05, String(sound));

      // 7. 途中で電波が切れる。1回だけなら、自分で送り直す。続くと止まり、もう一度押すと続きから送る
      const puts = [];
      let cut = 1;
      await p.route("**/api/files/uploads/*", async (route) => {
        const at = Number(new URL(route.request().url()).searchParams.get("at"));
        puts.push(at);
        if (at === 2_000_000 && cut > 0) {
          cut--;
          return route.abort("connectionfailed");
        }
        await new Promise((r) => setTimeout(r, 300));
        return route.continue();
      });
      await picker.setInputFiles([file("大きい.zip", BIGZIP, "application/zip")]);
      await p.locator(".comment-box input[type=file][accept^='image/*']").setInputFiles([file("板.png", PNG, "image/png")]);
      await p.locator(".comment-box .capture-remove").waitFor({ timeout: 8_000 });
      await box.fill("大きい資料");
      await sendBtn.click();
      await p.waitForFunction(() => /送信中… [1-9]\d?%/.test(document.querySelector(".send-btn")?.textContent ?? ""), null, { timeout: 8_000 }).catch(() => {});
      const during = [await sendBtn.textContent(), await box.getAttribute("readonly"), await picked.first().locator(".file-remove").isDisabled(), await sendBtn.isDisabled()];
      check("pc 7 送っている間は、割合が出て、書き足せない", /送信中… \d+%/.test(during[0]) && during[1] !== null && during[2] && during[3], JSON.stringify(during));
      // 送り先・写真・書式も変えられない(変えても、送る物には入らない)
      const shut = await p.locator(".comment-box").evaluate((el) => [...el.querySelectorAll(".send-kind input, .send-to select, .photo-pick-btn, .md-btn:not(.md-preview-toggle), .capture-remove")].map((x) => [x.className || x.type || x.tagName, x.disabled]));
      check("pc 7 送っている間は、送り先・写真・書式も変えられない", shut.length > 8 && shut.some(([c]) => /capture-remove/.test(c)) && shut.every(([, d]) => d), JSON.stringify(shut));
      await p.screenshot({ path: `${SP}/mv1794-pc-sending.png` });
      await chip("大きい.zip").waitFor({ timeout: 20_000 }).catch(() => {});
      check("pc 7 1回切れても、自分で送り直して届く", (await chip("大きい.zip").count()) === 1 && puts.join() === "0,2000000,2000000,3000000", puts.join());

      puts.length = 0;
      cut = 99;
      await picker.setInputFiles([file("大きい2.zip", BIGZIP, "application/zip")]);
      await box.fill("もう一度の資料");
      await sendBtn.click();
      const stop = p.locator(".question-notice", { hasText: "電波が切れました" });
      await stop.waitFor({ timeout: 30_000 }).catch(() => {});
      check("pc 7 切れたままなら止まり、文と選んだ物が残る", /ファイルを 40% まで送った所で/.test(String(await stop.allTextContents())) && (await box.inputValue()) === "もう一度の資料" && (await picked.count()) === 1 && !(await sendBtn.isDisabled()), String(await stop.allTextContents()));
      cut = 0;
      puts.length = 0;
      await sendBtn.click();
      await chip("大きい2.zip").waitFor({ timeout: 20_000 }).catch(() => {});
      const last = JSON.parse((await files({ task_id: t.id }))[0].text).files.at(-1);
      const got = await files({ task_id: t.id, from: last.from });
      check("pc 7 もう一度押すと、続きから送り、欠けずに届く", puts[0] === 2_000_000 && puts.length <= 6 && Buffer.from(got[1].resource.blob, "base64").equals(BIGZIP), puts.join());

      // 8. 送っている間に別の画面へ移り、送れなかった時は、知らせる
      cut = 99;
      await picker.setInputFiles([file("大きい3.zip", BIGZIP, "application/zip")]);
      await box.fill("閉じる前の文");
      await sendBtn.click();
      await p.waitForTimeout(800);
      await p.locator('a[href="/"], a[href="/ai"]').first().click();
      await p.waitForURL((u) => !u.pathname.startsWith("/tasks/"), { timeout: 10_000 });
      const toast = p.locator("[class*=toast]", { hasText: "コメントを送れませんでした" }).first();
      await toast.waitFor({ timeout: 25_000 }).catch(() => {});
      check("pc 8 画面を離れた後に送れなかった時も、知らせる", (await toast.count()) === 1);
      await fresh();
      check("pc 8 開き直すと、書いた文は残っている", (await box.inputValue()) === "閉じる前の文");

      // 8b. 送っている間に閉じて、すぐ開き直す。同じ文を2回送れず、終わったら欄が空になる
      cut = 0;
      let hold = null;
      const gate = new Promise((r) => (hold = r));
      await p.route("**/api/files/uploads/*", async (route) => {
        await gate;
        return route.continue();
      });
      const before = (await req("GET", `/api/tasks/${t.id}`)).json.activity.length;
      await picker.setInputFiles([file("大きい4.zip", BIGZIP, "application/zip")]);
      await box.fill("開き直す前の文");
      await sendBtn.click();
      await p.waitForFunction(() => /送信中… 0%/.test(document.querySelector(".send-btn")?.textContent ?? ""), null, { timeout: 8_000 });
      await p.locator('a[href="/"], a[href="/ai"]').first().click();
      await p.waitForURL((u) => !u.pathname.startsWith("/tasks/"), { timeout: 10_000 });
      await p.goBack();
      await box.waitFor({ timeout: 10_000 });
      await p.locator(".comment-box .file-note", { hasText: "前に押した分を送っています" }).waitFor({ timeout: 8_000 }).catch(() => {});
      const again = [await box.inputValue(), await box.getAttribute("readonly"), await sendBtn.isDisabled(), await sendBtn.textContent(), await p.locator(".comment-box .file-note").allTextContents()];
      check("pc 8b 開き直した画面も、送っている途中だと分かり、もう一度送れない", again[0] === "開き直す前の文" && again[1] !== null && again[2] && /送信中… 0%/.test(again[3]) && /前に押した分/.test(String(again[4])), JSON.stringify(again));
      await p.screenshot({ path: `${SP}/mv1794-pc-reopen.png` });
      hold();
      await chip("大きい4.zip").waitFor({ timeout: 20_000 }).catch(() => {});
      await p.waitForTimeout(300);
      const said = (await req("GET", `/api/tasks/${t.id}`)).json.activity;
      check("pc 8b 終わると欄が空になり、1回だけ届く", (await box.inputValue()) === "" && (await box.getAttribute("readonly")) === null && said.length === before + 1 && (await chip("大きい4.zip").count()) === 1, `${await box.inputValue()} ${said.length - before}`);
      await p.unroute("**/api/files/uploads/*");
    }
    await req("PATCH", `/api/tasks/${t.id}`, { status: "archived" });
    await ctx.close();
  }

  // 9. 上限の動画(50MB)が、少しずつ届いて、欠けずに戻る
  const big = (await req("POST", "/api/tasks", { title: "MV1794 長い動画", status: "todo" })).json.task;
  const body = Buffer.concat([MP4, Buffer.alloc(50_000_000 - MP4.length, 3)]);
  const st = (await req("POST", "/api/files/uploads", { name: "長い.mp4", bytes: body.length })).json;
  for (let at = 0; at < body.length; at += st.piece) await fetch(`${B}/api/files/uploads/${st.id}?at=${at}`, { method: "PUT", headers: { Cookie: COOKIE, origin: B }, body: body.subarray(at, at + st.piece) });
  const form = new FormData();
  form.append("text", "長い動画");
  form.append("uploads", JSON.stringify([{ id: st.id, name: "長い.mp4", bytes: body.length }]));
  const r = await fetch(`${B}/api/tasks/${big.id}/comments`, { method: "POST", headers: { Cookie: COOKIE, origin: B }, body: form });
  const meta = (await req("GET", `/api/tasks/${big.id}`)).json.files[0];
  const back = Buffer.from(await (await fetch(`${B}/api/files/${meta.id}?download=1`, { headers: { Cookie: COOKIE } })).arrayBuffer());
  const via = [];
  for (let part = 1; part; ) {
    const c = await files({ task_id: big.id, from: 1, part });
    via.push(Buffer.from(c[1].resource.blob, "base64"));
    part = JSON.parse(c[0].text).nextPart;
  }
  check("9 50MB の動画が、欠けずに往復し、AI にも切れで渡る", r.status === 201 && back.equals(body) && via.length === 10 && Buffer.concat(via).equals(body), `${r.status} ${back.length} ${via.length}`);
  await req("PATCH", `/api/tasks/${big.id}`, { status: "archived" });
  check("例外なし", errors.length === 0, errors.join(" / "));
} catch (e) {
  check("例外", false, String(e).slice(0, 400));
}
await browser.close();
console.log(fail ? `NG ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
