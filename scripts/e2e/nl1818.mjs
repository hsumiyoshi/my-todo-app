import { appendFileSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
// #1818: 添付の大きさと数の上限を外す。scripts/e2e/run.sh から起動する
// - 写真40枚を、選んだ順のまま送れる(後ろの方は、文より先に少しずつ送る)。枚数が多くても「送る」が画面の外へ出ない
// - 動画3本・大きい PDF・大きい文字のファイルを含む8個を一緒に送れ、AI が同じ中身を受け取れる
// - 大きい PDF はその場で開き、大きい文字のファイルは頭だけを出す
// - サーバーの空きに入らない時は、選んだ時に知らせ、「送る」を押せない。外せば送れる
// - 途中で切れた物を外すと、サーバーの送りかけも消える
// - 写真から取り込む画面も、枚数の上限が無い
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
  const r = await fetch(B + p, { method: m, headers: { Cookie: COOKIE, origin: B, "content-type": "application/json" }, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const mcp = async (name, args) => {
  const raw = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "claude-code:nl1818", "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  return JSON.parse(raw.split("\n").find((l) => l.startsWith("data:")).slice(5)).result.content;
};
const until = async (fn, ms = 30_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v || Date.now() > end) return v;
    await new Promise((ok) => setTimeout(ok, 200));
  }
};
/** 送りかけが、どこまで届いているか。消えていれば undefined(空きの数は、ほかの物が書いても動くので比べない) */
const sizeOf = async (id) => (await req("GET", `/api/files/uploads/${id}`)).json?.size;

// 名前は英数字にする(実物のファイルを渡す時、日本語の名前は、この端末のブラウザが開けない)
const dir = mkdtempSync(join(tmpdir(), "nl1818-"));
const put = (name, head, bytes) => {
  const p = join(dir, name);
  writeFileSync(p, head);
  if (bytes > statSync(p).size) appendFileSync(p, Buffer.alloc(bytes - statSync(p).size, 32));
  return p;
};
const film = (name) => {
  const p = join(dir, name);
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=10:duration=2", "-c:v", "libvpx", "-y", p]);
  return p;
};
const PDF = "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n";
const eight = [
  film("a1.webm"),
  film("a2.webm"),
  film("a3.webm"),
  put("big.pdf", PDF, 12_000_000),
  put("small.pdf", PDF, 0),
  put("big.log", "記録の頭\n".repeat(50), 3_000_000),
  put("memo.txt", "棚の寸法\n", 0),
  put("list.csv", "品,数\n板,3\n", 0),
];

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  // 40枚。左上の色で順番が分かり、残りはざらざらで縮まない(1枚が約0.9MB。合わせて文と一緒に送れる大きさを超える)
  const maker = await browser.newPage();
  const photos = [];
  for (let i = 0; i < 40; i++) {
    const b64 = await maker.evaluate((i) => {
      const c = document.createElement("canvas");
      c.width = c.height = 1000;
      const x = c.getContext("2d");
      const d = x.createImageData(1000, 1000);
      for (let k = 0; k < d.data.length; k++) d.data[k] = k % 4 === 3 ? 255 : Math.random() * 256;
      x.putImageData(d, 0, 0);
      x.fillStyle = `rgb(${i * 6},120,120)`;
      x.fillRect(0, 0, 300, 300);
      return c.toDataURL("image/jpeg", 0.9).split(",")[1];
    }, i);
    photos.push({ name: `p${i + 1}.jpg`, mimeType: "image/jpeg", buffer: Buffer.from(b64, "base64") });
  }
  /** AI の受け取った写真の、左上の赤みから順番を読む */
  const order = (list) =>
    maker.evaluate(async (list) => {
      const out = [];
      for (const s of list) {
        const im = new Image();
        im.src = `data:image/jpeg;base64,${s}`;
        await im.decode();
        const c = document.createElement("canvas");
        c.width = c.height = 1;
        c.getContext("2d").drawImage(im, 20, 20, 60, 60, 0, 0, 1, 1);
        out.push(Math.round(c.getContext("2d").getImageData(0, 0, 1, 1).data[0] / 6));
      }
      return out;
    }, list);
  const seen = async (id, n) => {
    const got = [];
    for (let from = 1; from <= n; ) {
      const c = (await mcp("get_attachments", { task_id: id, from })).filter((x) => x.type === "image");
      if (!c.length) break;
      got.push(...c.map((x) => x.data));
      from += c.length;
    }
    return order(got);
  };
  const same = (list) => list.length === 40 && list.every((v, i) => Math.abs(v - i) <= 0);

  for (const v of [
    { name: "phone", phone: true, size: { width: 390, height: 844 } },
    { name: "small", phone: true, size: { width: 375, height: 667 } },
    { name: "pc", size: { width: 1440, height: 900 } },
  ]) {
    const n = v.name;
    const t = (await req("POST", "/api/tasks", { title: `NL1818 ${n} 棚を直す`, description: "棚の写真を見る", status: "todo", assigneeType: "ai", assigneeId: "claude-code:nl1818" })).json.task;
    const ctx = await browser.newContext({ viewport: v.size, timezoneId: "Asia/Tokyo", ...(v.phone ? { isMobile: true, hasTouch: true } : {}) });
    await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
    await ctx.addInitScript(() => {
      try {
        localStorage.setItem("todo:ios-hint-dismissed", "1");
      } catch {
        // 枠の中では、端末の覚え書きを使えない
      }
    });
    const p = await ctx.newPage();
    p.on("pageerror", (e) => errors.push(`${n}: ${String(e)}`));
    await p.goto(`${B}/tasks/${t.id}`);
    const box = p.locator(".comment-box");
    const send = p.locator(".send-btn");
    await box.locator("textarea").first().waitFor({ timeout: 15_000 });
    const pickPhoto = box.locator("input[type=file][accept^='image/*']");
    const pickFile = box.locator("input[type=file]:not([accept^='image/*'])");
    const text = box.locator("textarea").first();
    const shown = async (label) => {
      await send.scrollIntoViewIfNeeded();
      const b = await box.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const s = document.querySelector(".send-btn").getBoundingClientRect();
        return { top: r.top, bottom: Math.max(r.bottom, s.bottom), send: s.bottom, height: innerHeight, wide: document.documentElement.scrollWidth - document.documentElement.clientWidth };
      });
      check(`${n} ${label}: 書く欄と「送る」が、1つの画面に収まる`, b.bottom - b.top < b.height * 0.9 && b.send <= b.height && b.wide <= 0, JSON.stringify(b));
      await p.screenshot({ path: `${SP}/nl1818-${n}-${label}.png` });
    };

    // 1. 写真40枚
    if (n !== "small") {
      await pickPhoto.setInputFiles(photos);
      await box.locator(".file-note", { hasText: "写真 40枚" }).waitFor({ timeout: 60_000 }).catch(() => {});
      check(`${n} 写真40枚を、全部選べる`, (await box.locator(".capture-thumb").count()) === 40 && (await box.locator(".photo-picks-error").count()) === 0, String(await box.locator(".photo-picks-error").allTextContents()));
      await shown("写真40枚");
      await text.fill("写真を順に見て");
      await send.click();
      const arrived = await until(async () => ((await box.locator(".capture-thumb").count()) === 0 ? 1 : 0), 90_000);
      const got = await seen(t.id, 40);
      check(`${n} 写真40枚が、選んだ順のまま AI に届く`, !!arrived && same(got), JSON.stringify(got));
      // 先に送った分(後ろの方)は、中身がディスクにある
      const last = (await req("GET", `/api/tasks/${t.id}/capture`)).json.attachments.at(-1);
      check(`${n} 先に送った写真も、画面の写真と同じ口で開く`, last?.position === 40 && (await p.evaluate(async (id) => (await createImageBitmap(await (await fetch(`/api/attachments/${id}`)).blob())).width, last.id).catch(() => 0)) === 1000, JSON.stringify(last));
      await p.screenshot({ path: `${SP}/nl1818-${n}-写真を送った後.png` });
    }

    // 2. 8個を一緒に
    await pickFile.setInputFiles(eight);
    await box.locator(".file-note", { hasText: "場面の絵 " }).waitFor({ timeout: 40_000 }).catch(() => {});
    check(`${n} 8個を全部選べ、場面の絵の知らせは1行だけ`, (await box.locator(".file-chip").count()) === 8 && (await box.locator(".file-note").count()) === 1 && (await box.locator(".photo-picks-error").count()) === 0, JSON.stringify([await box.locator(".file-note").allTextContents(), await box.locator(".photo-picks-error").allTextContents()]));
    await shown("8個");
    await text.fill("ファイルを8個");
    await send.click();
    const files = await until(async () => {
      const f = (await req("GET", `/api/tasks/${t.id}`)).json.files;
      return f?.length === 8 ? f : null;
    }, 60_000);
    check(`${n} 8個が付く`, files?.map((f) => f.name).sort().join() === eight.map((f) => f.split("/").pop()).sort().join(), JSON.stringify(files?.map((f) => f.name)));
    const big = files?.find((f) => f.name === "big.pdf");
    const parts = [];
    for (let part = 1; part && big; ) {
      const c = await mcp("get_files", { task_id: t.id, from: files.indexOf(big) + 1, part });
      parts.push(Buffer.from(c.find((x) => x.resource)?.resource.blob ?? "", "base64"));
      part = JSON.parse(c[0].text).nextPart;
    }
    check(`${n} 12MB の PDF を、AI が切れで受け取れる`, Buffer.concat(parts).length === 12_000_000 && parts.length === 3, String(parts.map((x) => x.length)));
    const head = await fetch(`${B}/api/files/${big?.id}`, { headers: { Cookie: COOKIE, range: "bytes=0-99" } });
    check(`${n} 大きい PDF は、頼まれた所だけを返し、その場で開く`, head.status === 206 && (await head.arrayBuffer()).byteLength === 100 && /^inline/.test(head.headers.get("content-disposition")) && head.headers.get("content-type") === "application/pdf", `${head.status} ${head.headers.get("content-disposition")}`);
    await p.reload();
    await p.locator(".file-open", { hasText: "big.log" }).first().click();
    const log = p.locator(".file-text").first();
    check(`${n} 大きい文字のファイルは、頭がその場に出る`, await until(async () => /記録の頭/.test((await log.textContent().catch(() => "")) ?? ""), 10_000));
    await p.screenshot({ path: `${SP}/nl1818-${n}-大きい文字.png` });
    await p.goto(`${B}/tasks/${t.id}`);
    await text.waitFor({ timeout: 15_000 });

    // 3. 空きに入らない
    await p.route("**/api/files/uploads", (r) => (r.request().method() === "GET" ? r.fulfill({ json: { room: 1_000_000 } }) : r.continue()));
    await pickFile.setInputFiles([eight[3]]);
    const short = box.locator(".photo-picks-error", { hasText: "サーバーの空きが足りません" });
    await short.waitFor({ timeout: 10_000 }).catch(() => {});
    await text.fill("入らない PDF");
    check(`${n} 空きに入らない物は、選んだ時に知らせ、「送る」を押せない`, (await short.textContent().catch(() => "")) === "サーバーの空きが足りません(空き 1.0MB。添えた物は合わせて 12.0MB)。いくつか外してください" && (await send.isDisabled()), String(await box.locator(".photo-picks-error").allTextContents()));
    await box.locator(".file-remove").click();
    check(`${n} 外すと、「送る」を押せる`, (await short.count()) === 0 && (await send.isEnabled()));
    await p.unroute("**/api/files/uploads");

    // 4. 途中で切れた物を外すと、送りかけも消える
    let dropped = null;
    let half = null;
    p.on("request", (r) => {
      const id = /\/api\/files\/uploads\/([^?]+)/.exec(r.url())?.[1];
      if (id && r.method() === "PUT") half = id;
      if (id && r.method() === "DELETE") dropped = id;
    });
    await p.route("**/api/files/uploads/*?at=*", (r) => (Number(new URL(r.request().url()).searchParams.get("at")) >= 6_000_000 ? r.abort() : r.continue()));
    await pickFile.setInputFiles([eight[3]]);
    await text.fill("途中で切れる");
    await send.click();
    const stop = box.locator(".photo-picks-error, .question-error, .comment-error, [role=alert]", { hasText: "まで送った所で" }).first();
    await stop.waitFor({ timeout: 40_000 }).catch(() => {});
    const held = await sizeOf(half);
    await box.locator(".file-remove").click();
    const back = await until(async () => (await sizeOf(half)) === undefined, 10_000);
    check(`${n} 途中で切れた物を外すと、サーバーの送りかけも消える`, held > 5_000_000 && dropped === half && back, `${held} ${half} ${dropped}`);
    await p.unroute("**/api/files/uploads/*?at=*");

    // 5. 受け取れない中身は、初めの1切れで断る(前は、全部を送った後に断っていた)
    let pieces = 0;
    p.on("request", (r) => r.method() === "PUT" && r.url().includes("/api/files/uploads/") && pieces++);
    await pickFile.setInputFiles([put("odd.bin", "\u0001\u0000\u0002\u0000", 12_000_000)]);
    await text.fill("読めない物");
    await send.click();
    const odd = box.locator(".photo-picks-error, .question-error, .comment-error, [role=alert]", { hasText: "「odd.bin」は、文字としても PDF としても読めませんでした" }).first();
    check(`${n} 受け取れない中身は、初めの1切れで断る`, (await odd.waitFor({ timeout: 20_000 }).then(() => true, () => false)) && pieces === 1, `${pieces} ${await box.locator("[role=alert]").allTextContents()}`);
    await box.locator(".file-remove").click();
    await text.fill("");

    // 6. 写真から取り込む
    if (n === "phone") {
      await p.goto(`${B}/capture`);
      await p.setInputFiles("#capture-choose", photos);
      await p.locator(".capture-count", { hasText: "送る写真 40枚" }).waitFor({ timeout: 60_000 }).catch(() => {});
      check(`${n} 取り込み: 40枚を選べる`, (await p.locator(".capture-count").textContent()) === "送る写真 40枚" && (await p.locator(".capture-error").count()) === 0 && (await p.locator(".capture-send").isEnabled()), String(await p.locator(".capture-error").allTextContents()));
      // 送っている間は、一言も写真も変えられない。貼った写真は、受け取らずに知らせる
      await p.locator(".capture-note textarea, textarea.capture-note, .capture textarea").first().fill("棚の写真");
      let go;
      const gate = new Promise((r) => (go = r));
      await p.route("**/api/files/uploads", async (r) => {
        await gate;
        await r.continue();
      });
      await p.locator(".capture-send").tap();
      await p.locator(".capture-send", { hasText: "送っています" }).waitFor({ timeout: 10_000 }).catch(() => {});
      const held = await p.evaluate(() => {
        const dt = new DataTransfer();
        dt.items.add(new File([new Uint8Array([255, 216, 255, 224])], "x.jpg", { type: "image/jpeg" }));
        window.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
        const all = (s, f) => [...document.querySelectorAll(s)].every(f);
        return [all(".capture-remove", (b) => b.disabled), all(".capture-take, .capture-choose, .capture-send", (b) => b.disabled), document.querySelector("textarea").readOnly, document.querySelectorAll(".capture-remove").length];
      });
      const told = await p.locator(".app-toast", { hasText: "送り終えてから、もう一度入れてください" }).waitFor({ timeout: 5_000 }).then(() => true, () => false);
      check(`${n} 取り込み: 送っている間は、一言も写真も変えられず、貼ると知らせる`, held.join() === "true,true,true,40" && told, `${held} ${told}`);
      await p.screenshot({ path: `${SP}/nl1818-${n}-取り込みを送っている間.png` });
      go();
      await p.waitForSelector(".capture-sent", { timeout: 90_000 }).catch(() => {});
      const seq = (await p.locator(".capture-sent").textContent().catch(() => ""))?.match(/#(\d+)/)?.[1];
      const intake = seq && (await req("GET", `/api/tasks?q=${encodeURIComponent("#" + seq)}`)).json.tasks[0];
      check(`${n} 取り込み: 40枚が、選んだ順のまま届く`, !!intake && same(await seen(intake.id, 40)), seq);
    }
    await req("PATCH", `/api/tasks/${t.id}`, { status: "archived" });
    await ctx.close();
  }
  check("例外なし", errors.length === 0, errors.join(" / "));
} catch (e) {
  check("例外", false, String(e).slice(0, 400));
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
console.log(fail ? `NG ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
