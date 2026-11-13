import fs from "node:fs";
import { chromium } from "playwright-core";
// E2E テスト(#239 写真から取り込む)。scripts/e2e/run.sh から起動する。
// 接続先は環境変数で渡す: E2E_BASE / E2E_PASSWORD / E2E_TOKEN
const __E2E = {
  base: process.env.E2E_BASE ?? "http://127.0.0.1:4024",
  password: process.env.E2E_PASSWORD ?? "testpass",
  token: process.env.E2E_TOKEN ?? "testtoken",
  out: new URL("./out", import.meta.url).pathname,
  chromium: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium",
};

const B = __E2E.base;
const SP = __E2E.out;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: __E2E.chromium });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await ctx.request.post(`${B}/api/login`, { data: { password: __E2E.password } });
const m = await ctx.newPage();
const errors = [];
m.on("pageerror", (e) => errors.push(String(e)));

// 入口: 左下の＋のすぐ上にカメラのボタン
await m.goto(`${B}/`);
await m.waitForTimeout(1000);
const cam = await m.locator(".capture-fab").boundingBox();
const plus = await m.locator(".add-fab").boundingBox();
check("camera button sits above +", !!cam && !!plus && cam.y + cam.height < plus.y && Math.abs(cam.x + cam.width / 2 - (plus.x + plus.width / 2)) <= 2, JSON.stringify({ cam, plus }));
await m.locator(".capture-fab").tap();
await m.waitForURL("**/capture");

// 写真を作る: 長いスクショ(1170x4000)と紙の写真(1600x1200)
const mk = async (w, h, name, type) => {
  const b64 = await m.evaluate(([w, h, type]) => {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const x = c.getContext("2d");
    x.fillStyle = "#fff";
    x.fillRect(0, 0, w, h);
    x.fillStyle = "#222";
    x.font = "40px sans-serif";
    for (let y = 60; y < h; y += 70) x.fillText(`提出物は10月20日まで(${y})`, 40, y);
    return c.toDataURL(type).split(",")[1];
  }, [w, h, type]);
  const f = `${SP}/capture-${name}`;
  fs.writeFileSync(f, Buffer.from(b64, "base64"));
  return f;
};
const files = [await mk(1170, 4000, "mail.png", "image/png"), await mk(1600, 1200, "paper.jpg", "image/jpeg")];
await m.setInputFiles("#capture-choose", files);
await m.waitForSelector(".capture-thumb");
await m.waitForTimeout(400);
// 長いスクショは3つに分けて送るが、画面には元の1枚として出す(#243)
check("one card per picked photo", (await m.locator(".capture-thumb").count()) === 2);
check("long screenshot says it is split", JSON.stringify(await m.locator(".capture-part").allTextContents()) === JSON.stringify(["3枚に分けて送る"]));
check("count shows photos and pieces", (await m.locator(".capture-count").textContent()).includes("送る写真 2枚(長い写真を分けて、4枚で送ります)"));
await m.locator(".capture-thumb").nth(1).locator(".capture-remove").tap();
check("a photo can be removed", (await m.locator(".capture-thumb").count()) === 1);
await m.locator(".capture-thumb").nth(0).locator(".capture-remove").tap();
check("a split photo is removed whole", (await m.locator(".capture-thumb").count()) === 0);
// 画面1枚分のスクショ(1179x2556)は分けない
await m.setInputFiles("#capture-choose", [await mk(1179, 2556, "screen.png", "image/png")]);
await m.waitForSelector(".capture-thumb");
check("a one-screen screenshot is not split", (await m.locator(".capture-part").count()) === 0 && (await m.locator(".capture-thumb").count()) === 1);
await m.locator(".capture-thumb").nth(0).locator(".capture-remove").tap();
await m.setInputFiles("#capture-choose", files);
await m.waitForTimeout(600);
await m.fill("#capture-note", "提出物と締切だけ拾って");
check("private AI reads by default", (await m.locator(".capture-readers .chip-btn.on").textContent()) === "プライベートAI");
check("send button counts picked photos", (await m.locator(".capture-send").textContent()).includes("(2枚)"));
// 書き終えて欄を離れると、画面下のタブ(#566)が戻る。送るボタンはその上に浮かべる
await m.locator("#capture-note").blur();
await m.waitForTimeout(300);
const send = await m.locator(".capture-send").boundingBox();
const menu = await m.locator(".tabbar").boundingBox();
check("send button stays above the tab bar", send.y + send.height <= menu.y, JSON.stringify({ send, menu }));
await m.locator(".capture-send").tap();
await m.waitForSelector(".capture-sent");
const seq = (await m.locator(".capture-sent").textContent()).match(/#(\d+)/)?.[1];
check("intake requested", !!seq);
await m.screenshot({ path: `${SP}/capture-sent.png` });

const get = (path) => m.evaluate(async (path) => (await fetch(path)).json(), path);
const intake = (await get(`/api/tasks?q=${encodeURIComponent("#" + seq)}`)).tasks[0];
check("intake goes to the private AI with #取り込み", intake.assigneeId === "claude-code:private" && intake.tags.includes("取り込み") && intake.status === "todo", JSON.stringify(intake));
const info = await get(`/api/tasks/${intake.id}/capture`);
check("4 photos stored", info.attachments.length === 4, JSON.stringify(info.attachments));

// AI: MCP で写真を読み、写真から作ったタスクを起票する
const mcp = async (name, args) => {
  const r = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${__E2E.token}`, "X-Actor-Id": "claude-code:private", "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const t = await r.text();
  const line = t.split("\n").find((l) => l.startsWith("data:"));
  return JSON.parse(line ? line.slice(5) : t).result;
};
const att = await mcp("get_attachments", { task_id: intake.id });
check("get_attachments returns 4 images", att.content.filter((c) => c.type === "image" && c.mimeType === "image/jpeg").length === 4);
// 人間に渡すタスクなので、手順も書く(#666。無いと create_task が受け付けない)
const made = JSON.parse((await mcp("create_task", { title: "出欠票を出す", status: "inbox", dueDate: "2026-10-20", sourceTaskId: intake.id, steps: ["学校の窓口で、出欠票を出す"] })).content[0].text).task;
check("created task points to the intake", made.sourceTaskId === intake.id);
// 手順を書かずに作ろうとすると、断られる(写真の取り込みから作るタスクも、人間の担当)
const bare = await mcp("create_task", { title: "集金袋を出す", status: "inbox", sourceTaskId: intake.id });
check("a task from a photo needs steps too", bare.isError === true && bare.content[0].text.includes("手順が有りません"), bare.content[0].text.slice(0, 80));
check("the created task carries its steps", JSON.stringify(made.steps) === JSON.stringify(["学校の窓口で、出欠票を出す"]), JSON.stringify(made.steps));

// 人間: Inbox の札から元の写真を開ける
await m.goto(`${B}/inbox`);
await m.waitForTimeout(1200);
const chip = m.locator(".row", { hasText: "出欠票を出す" }).locator(".source-ref");
check("inbox row shows the photo tag", (await chip.textContent()) === `写真 #${seq}`);
await chip.tap();
await m.waitForSelector(".photo-grid img");
check("intake detail shows photos and derived task", (await m.locator(".photo-grid img").count()) === 4 && (await m.locator(".photo-derived li", { hasText: "出欠票を出す" }).count()) === 1);
await m.locator(".photo-thumb").first().tap();
await m.waitForSelector(".photo-lightbox img");
await m.screenshot({ path: `${SP}/capture-lightbox.png` });
await m.locator(".photo-lightbox").tap();
check("lightbox closes", (await m.locator(".photo-lightbox").count()) === 0);

// #348: 写真を描けず、白い下地だけが残る端末を真似る(drawImage が何も描かない)
const paper = await mk(1600, 1200, "paper348.jpg", "image/jpeg");
const blankPage = async (mode) => {
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.addInitScript((mode) => {
    const orig = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (src, ...rest) {
      // first: 元の大きさで読んだ写真だけ描けない(縮めて読み直せば描ける)。all: どの読み方でも描けない
      const full = (src instanceof ImageBitmap || src instanceof HTMLImageElement) && (src.width ?? 0) > 1280;
      if (mode === "all" || (mode === "first" && full)) return;
      return orig.call(this, src, ...rest);
    };
  }, mode);
  await p.goto(`${B}/capture`);
  await p.waitForTimeout(800);
  await p.setInputFiles("#capture-choose", [paper]);
  await p.waitForTimeout(1500);
  return p;
};
const p1 = await blankPage("first");
check("blank #348: retries another way and keeps the photo", (await p1.locator(".capture-thumb").count()) === 1 && (await p1.locator(".capture-error").count()) === 0);
await p1.close();
const p2 = await blankPage("all");
const err = (await p2.locator(".capture-error").textContent().catch(() => "")) ?? "";
check("blank #348: tells before sending, with the photo's type and size", err.includes("真っ白になって読めない写真") && err.includes("image/jpeg・1600×1200"), err);
check("blank #348: the blank photo is not listed and cannot be sent", (await p2.locator(".capture-thumb").count()) === 0 && (await p2.locator(".capture-send").count()) === 0);
await p2.screenshot({ path: `${SP}/capture-blank348.png` });
await p2.close();
check("no page errors", errors.length === 0, errors.join(" | "));

await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
