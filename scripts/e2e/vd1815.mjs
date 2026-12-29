import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
// #1815: 写真アプリの動画を、「写真」のボタンから選べるようにする。scripts/e2e/run.sh から起動する
// - 選ぶ窓に image/* だけを伝えると、iPhone は写真の一覧から動画を外す。書く欄の全部で、動画も伝える
// - 写真と動画を一緒に選ぶと、写真は縮めた写真、動画はファイルとして添い、担当の AI が受け取れる
// - サーバーの空きに入らない動画は、選んだ時に、空き・切り方・何秒まで入るかを出す(#1818)
// - 秘書の窓は、読めない訳と、代わりに添える所を出す
// この端末のブラウザは iPhone の選ぶ窓を出せない。伝える種類と、選んだ後の動きを確かめる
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
  const head = ai ? { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": ai } : { Cookie: COOKIE, origin: B };
  const r = await fetch(B + p, { method: m, headers: { ...head, "content-type": "application/json" }, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const AI = "claude-code:vd1815";
const mcp = async (name, args) => {
  const raw = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": AI, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  return JSON.parse(raw.split("\n").find((l) => l.startsWith("data:")).slice(5)).result.content;
};
const until = async (fn, ms = 15_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v || Date.now() > end) return v;
    await new Promise((ok) => setTimeout(ok, 200));
  }
};

const dir = mkdtempSync(join(tmpdir(), "vd1815-"));
const film = (out, seconds, ...codec) => {
  try {
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `testsrc=size=320x240:rate=10:duration=${seconds}`, ...codec, "-y", join(dir, out)]);
    return true;
  } catch {
    return false;
  }
};
/** iPhone のカメラと同じ形(MOV の入れ物に HEVC)。作る道具が無い所では、頭の印だけが同じ物を使う */
const hevc = film("IMG_0815.MOV", 2, "-c:v", "libx265", "-x265-params", "log-level=none", "-tag:v", "hvc1", "-f", "mov");
const MOV = hevc ? readFileSync(join(dir, "IMG_0815.MOV")) : Buffer.concat([Buffer.from([0, 0, 0, 20]), Buffer.from("ftypqt  "), Buffer.alloc(3000, 7)]);
/** 10秒で51MB の動画。中身の後ろに、読まれない詰め物を足す(実物のファイルを渡すので、名前は英数字にする。日本語の名前は、この端末のブラウザが開けない) */
const LONG = join(dir, "IMG_0900.webm");
const long = film("IMG_0900.webm", 10, "-c:v", "libvpx");
if (long) appendFileSync(LONG, Buffer.alloc(51_000_000 - statSync(LONG).size));
console.log("試しの動画", hevc ? "HEVC の MOV" : "印だけの MOV", MOV.length, long ? "長い動画あり" : "長い動画なし");

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  const maker = await browser.newPage();
  await maker.setContent('<div style="font-size:40px;background:linear-gradient(#c33,#33c)">棚の板 棚の板 棚の板 棚の板</div>');
  const PNG = await maker.screenshot({ clip: { x: 0, y: 0, width: 200, height: 200 } });
  await maker.close();
  const photo = { name: "棚.png", mimeType: "image/png", buffer: PNG };
  const mov = (name = "IMG_0815.MOV") => ({ name, mimeType: "video/quicktime", buffer: MOV });

  for (const v of [
    { name: "phone", phone: true, size: { width: 390, height: 844 } },
    { name: "small", phone: true, size: { width: 375, height: 667 } },
    { name: "narrow", phone: true, size: { width: 320, height: 640 } },
    { name: "pc", size: { width: 1440, height: 900 } },
  ]) {
    const n = v.name;
    const make = async (title) => {
      const t = (await req("POST", "/api/tasks", { title: `VD1815 ${n} ${title}`, description: "棚を直す", status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;
      await mcp("claim_task", { task_id: t.id });
      return t;
    };
    const [work, reported, quiz] = [await make("棚を測る"), await make("棚を塗る"), await make("棚の色")];
    await req("POST", `/api/tasks/${work.id}/comments`, { text: "測り始めました" }, AI);
    await mcp("complete_task", { id: reported.id, report: "## 何の話か\n\n棚の話です。\n\n## あなたの分\n\nあなたの分は、ありません", purpose: "棚を使えるようにする" });
    await mcp("ask_human", { task_id: quiz.id, question: "## 何の話か\n\n棚の話です。\n\n棚の色はどちらにしますか。", options: ["白", "木の色"], purpose: "棚を使えるようにする" });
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
    const detail = async (id) => (await req("GET", `/api/tasks/${id}`)).json;
    const pick = (box) => box.locator("input[type=file][accept^='image/*']");
    const wide = () => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

    /** 欄を1つ見る: ボタンの字・伝える種類・写真と動画を一緒に選んだ後。tight は、欄が細く、「写真」の時から送るボタンが次の行にある所 */
    const look = async (label, box, sendBtn, tight = false) => {
      const accept = await pick(box).getAttribute("accept");
      check(`${n} ${label}: 選ぶ窓に、写真と動画の両方を伝える`, accept === "image/*,video/*", accept);
      const btn = box.locator(".photo-pick-btn:not(.file-pick-btn)");
      await btn.scrollIntoViewIfNeeded();
      const [b, f, s] = [await btn.boundingBox(), await box.locator(".file-pick-btn").boundingBox(), sendBtn ? await sendBtn.boundingBox() : null];
      const over = await box.evaluate((el) => [...el.querySelectorAll("button:not(.md-btn), input:not([type=file]), textarea")].some((x) => x.offsetParent && x.getBoundingClientRect().right > el.getBoundingClientRect().right + 0.5));
      check(`${n} ${label}: ボタンが、欄の右へはみ出さない`, !over);
      check(`${n} ${label}: 「写真・動画」と「ファイル」と送るボタンが、1行に並ぶ`, (await btn.textContent()) === "写真・動画" && Math.abs(b.y - f.y) < 1 && b.height === f.height && b.height < 50 && f.x >= b.x + b.width && f.x + f.width <= v.size.width && (!s || (s.x + s.width <= v.size.width && (tight || (Math.abs(s.y + s.height / 2 - b.y - b.height / 2) < 12 && s.x >= f.x + f.width)))), JSON.stringify([b, f, s]));
      await pick(box).setInputFiles([photo, mov()]);
      await box.locator(".capture-thumb").first().waitFor({ timeout: 8_000 }).catch(() => {});
      await box.locator(".file-note", { hasText: "場面の絵" }).filter({ hasNotText: "作っています" }).waitFor({ timeout: 30_000 }).catch(() => {});
      check(`${n} ${label}: 写真は札に、動画はファイルに分かれて並ぶ`, (await box.locator(".capture-thumb").count()) === 1 && (await box.locator(".file-chip").count()) === 1 && /IMG_0815\.MOV/.test(await box.locator(".file-chip").textContent()) && (await box.locator(".photo-picks-error").count()) === 0 && (await wide()) <= 0, String(await box.locator(".photo-picks-error").allTextContents()));
      await p.screenshot({ path: `${SP}/vd1815-${n}-${label}.png` });
    };
    /** 送った後: 写真と動画が付き、担当の AI が、同じ中身を受け取れる */
    const arrived = async (label, id) => {
      const d = await until(async () => {
        const x = await detail(id);
        return x.files?.length ? x : null;
      });
      const f = d?.files?.[0];
      check(`${n} ${label}: 送ると、動画と写真が1つずつ付く`, d?.files?.length === 1 && f.kind === "video" && f.name === "IMG_0815.MOV", JSON.stringify(d?.files));
      const shots = await mcp("get_attachments", { task_id: id });
      check(`${n} ${label}: 担当の AI が、写真を見られる`, shots.filter((c) => c.type === "image").length === 1);
      const got = await mcp("get_files", { task_id: id, from: 1, part: 1 });
      const blob = got.map((c) => c.resource?.blob ?? c.data).filter(Boolean).map((s) => Buffer.from(s, "base64"));
      check(`${n} ${label}: 担当の AI が、動画を同じ中身で受け取れる`, blob.some((x) => x.equals(MOV)), JSON.stringify(got).slice(0, 200));
    };

    // 1. タスクのコメント
    await p.goto(`${B}/tasks/${work.id}`);
    const cbox = p.locator(".comment-box");
    await cbox.locator("textarea").first().waitFor({ timeout: 15_000 });
    await p.locator(".send-note").first().waitFor();
    await p.waitForTimeout(700);
    await cbox.locator("textarea").first().click();
    await look("コメント", cbox, null);
    // サーバーの空きに入らない動画。外せば、写真と、入る動画はそのまま送れる
    if (long && n !== "small") {
      await p.route("**/api/files/uploads", (r) => (r.request().method() === "GET" ? r.fulfill({ json: { room: 45_000_000 } }) : r.continue()));
      await pick(cbox).setInputFiles([LONG]);
      const why = cbox.locator(".photo-picks-error", { hasText: "秒くらいまでなら" });
      await why.waitFor({ timeout: 15_000 }).catch(() => {});
      const words = String(await cbox.locator(".photo-picks-error").allTextContents());
      check(`${n} コメント: 空きに入らない動画は、選んだ時に、空き・切り方・何秒まで入るかを出す`, /サーバーの空きが足りません\(空き 45\.0MB。添えた物は合わせて 51\.0MB\)/.test(words) && /ビデオを新規クリップとして保存/.test(words) && /「IMG_0900\.webm」は、7秒くらいまでなら入ります/.test(words), words);
      check(`${n} コメント: 入らない間は送れず、先に選んだ物は残る`, (await cbox.locator(".file-chip").count()) === 2 && (await cbox.locator(".capture-thumb").count()) === 1);
      await why.scrollIntoViewIfNeeded();
      await p.screenshot({ path: `${SP}/vd1815-${n}-大きい.png` });
      await cbox.locator("textarea").first().fill("入らない");
      check(`${n} コメント: 入らない間は、「送る」を押せない`, await p.locator(".send-btn").isDisabled());
      await cbox.locator(".file-chip", { hasText: "IMG_0900" }).locator(".file-remove").click();
      check(`${n} コメント: 入らない動画を外すと、知らせが消える`, (await cbox.locator(".photo-picks-error").count()) === 0 && (await cbox.locator(".file-chip").count()) === 1);
      await p.unroute("**/api/files/uploads");
    }
    await cbox.locator("textarea").first().fill("この動きを見て");
    await p.locator(".send-btn").click();
    await arrived("コメント", work.id);

    // 2. 写真だけの時は、前と同じ(縮めた写真だけが付く)
    await cbox.locator(".capture-thumb").waitFor({ state: "detached", timeout: 15_000 }).catch(() => {});
    await pick(cbox).setInputFiles([photo]);
    await cbox.locator(".capture-thumb").first().waitFor({ timeout: 8_000 });
    check(`${n} 写真だけ: ファイルの札も、断りも出ない`, (await cbox.locator(".file-chip, .file-note, .photo-picks-error").count()) === 0);
    await cbox.locator("textarea").first().fill("写真だけ");
    await p.locator(".send-btn").click();
    const two = await until(async () => ((await mcp("get_attachments", { task_id: work.id })).filter((c) => c.type === "image").length === 2 ? await detail(work.id) : null));
    check(`${n} 写真だけ: 写真が1枚増え、ファイルは増えない`, two?.files?.length === 1, JSON.stringify(two?.files?.map((f) => f.name)));

    // 3. タスクを開いた所の「続けて依頼する」と、質問の答え
    await p.goto(`${B}/tasks/${reported.id}`);
    const rep = p.locator(".detail-question.report");
    await rep.getByRole("button", { name: "続けて依頼する", exact: true }).click();
    const again = rep.locator("form.question-free");
    await again.waitFor({ timeout: 5_000 });
    await look("続けて依頼する", again, again.locator("button[type=submit]"));
    await again.locator("input:not([type=file])").fill("動画の所を直して");
    await again.locator("button[type=submit]").click();
    await arrived("続けて依頼する", reported.id);
    await p.goto(`${B}/tasks/${quiz.id}`);
    const ans = p.locator("form.question-free").first();
    await ans.waitFor({ timeout: 15_000 });
    await look("質問の答え", ans, ans.locator("button[type=submit]"));

    // 4. AI の画面の、依頼と返信
    await p.goto(`${B}/ai?task=${work.id}`);
    const col = p.locator(`section.ai-col:has(#ai-thread-${work.id})`);
    await col.waitFor({ timeout: 15_000 });
    const reply = p.locator(`#ai-thread-${work.id}`).getByRole("button", { name: "返信", exact: true });
    await reply.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await p.waitForTimeout(500);
    await reply.click();
    const rbox = p.locator(`#ai-thread-${work.id} .ai-reply`);
    await rbox.waitFor({ timeout: 5_000 });
    await look("AIの返信", rbox, rbox.locator("button.primary"), n === "narrow" || n === "pc");
    await rbox.locator(".file-remove").click();
    await rbox.locator(".capture-remove").click();
    await p.goto(`${B}/ai?task=${work.id}`);
    await col.waitFor({ timeout: 15_000 });
    const ask = col.locator(".ai-ask").first();
    const small = ask.locator(".photo-pick-btn.compact:not(.file-pick-btn)");
    check(`${n} AIの依頼: たたんだ欄の絵のボタンも、名前に「動画」が入る`, /依頼に写真か動画を添える/.test((await small.getAttribute("aria-label")) ?? ""), await small.getAttribute("aria-label"));
    await ask.locator("textarea").fill(`VD1815 ${n} 動画のとおりに切る`);
    await ask.locator(".photo-pick-btn", { hasText: "写真・動画" }).waitFor({ timeout: 5_000 });
    await look("AIの依頼", ask, ask.locator("button.primary"), n === "pc");

    // 5. 秘書の窓は、動画を読めない。選んだ時に、訳と代わりの所を出す
    await req("POST", "/api/chat/key", { key: "sk-ant-api03-vd1815-aaaaaaaaaaaaaaaaaaaa" });
    await p.goto(`${B}/`);
    if (v.phone) await p.locator(".chat-fab").tap();
    else await p.locator(".sidebar .nav-button", { hasText: "秘書と話す" }).click();
    const compose = p.locator("section.ai-chat .ai-chat-compose");
    const shown = await compose.locator(".photo-pick-btn:not(.file-pick-btn)").waitFor({ timeout: 10_000 }).then(() => true, () => false);
    check(`${n} 秘書: 書く欄が出る`, shown);
    if (shown) {
      check(`${n} 秘書: ボタンは「写真」のまま`, (await compose.locator(".photo-pick-btn:not(.file-pick-btn)").textContent()) === "写真");
      await pick(compose).setInputFiles([mov(), photo]);
      await compose.locator(".capture-thumb").first().waitFor({ timeout: 8_000 }).catch(() => {});
      const why = String(await compose.locator(".photo-picks-error").allTextContents());
      check(`${n} 秘書: 動画は、読めない訳と、代わりに添える所を出す。写真は並ぶ`, /「IMG_0815\.MOV」は、秘書の窓では読めません\(読めるのは、写真・PDF・文字のファイル\)。AI の画面の依頼か、タスクのコメントに添えると/.test(why) && (await compose.locator(".file-chip").count()) === 0 && (await compose.locator(".capture-thumb").count()) === 1, why);
      await p.screenshot({ path: `${SP}/vd1815-${n}-秘書.png` });
    }
    await ctx.close();
  }
  check("例外なし", errors.length === 0, errors.join(" / "));
} catch (e) {
  fail++;
  console.log("FAIL 例外", e);
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
console.log(fail ? `${fail} FAILED` : "ALL PASS");
process.exit(fail ? 1 : 0);
