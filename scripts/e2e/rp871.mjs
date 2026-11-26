import { chromium } from "playwright-core";
// #871: AI の画面で「返信」を押した欄に、画面のコピーを貼り付けて添えられる。
// 別の窓でスクショを撮って戻っても貼れる。画像を拾えなかった時は、届いた形を欄の下に出す。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const H = (ai) => (ai ? { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": ai } : { Cookie: COOKIE, "content-type": "application/json", origin: B });
const req = async (m, p, b, ai) => { const r = await fetch(B + p, { method: m, headers: H(ai), body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };
const AI = "claude-code:app-dev";
const newTask = async (title) => (await req("POST", "/api/tasks", { title, status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;

const t = await newTask("RP871 返信に画像を貼る");
const comments = async (id) => ((await req("GET", `/api/tasks/${id}`)).json?.activity ?? []).filter((a) => a.action === "comment").map((a) => JSON.parse(a.detail).text);
const photosOf = async (id) => (await req("GET", `/api/tasks/${id}/capture`)).json?.attachments ?? [];

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const errors = [];
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, permissions: ["clipboard-read", "clipboard-write"] });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
p.on("pageerror", (e) => errors.push(String(e)));
await p.goto(`${B}/ai`);
/** 返信の欄を開く */
const openReply = async (id) => {
  const th = p.locator(`#ai-thread-${id}`);
  await th.waitFor({ timeout: 10_000 });
  await th.getByRole("button", { name: "返信", exact: true }).click();
  const box = th.locator(".ai-reply");
  await box.locator("textarea").waitFor();
  return box;
};

// 1色だけの画像は真っ白として断るので(#348)、色の付いた絵を描く
const drawPng = (label) =>
  p.evaluate((text) => {
    const c = document.createElement("canvas");
    c.width = 320;
    c.height = 240;
    const g = c.getContext("2d");
    const grad = g.createLinearGradient(0, 0, 320, 240);
    grad.addColorStop(0, "#4a6cf7");
    grad.addColorStop(1, "#f7c84a");
    g.fillStyle = grad;
    g.fillRect(0, 0, 320, 240);
    g.fillStyle = "#000";
    g.font = "28px sans-serif";
    g.fillText(text, 20, 120);
    return c.toDataURL("image/png");
  }, label);

// 1. 返信の欄に画像を貼る: 写真の札が出て、本文と一緒に送れる
const box = await openReply(t.id);
const area = box.locator("textarea");
await area.evaluate(async (el, url) => {
  const blob = await (await fetch(url)).blob();
  const dt = new DataTransfer();
  dt.items.add(new File([blob], "shot.png", { type: "image/png" }));
  el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
}, await drawPng("paste"));
await box.locator(".capture-thumb").first().waitFor({ timeout: 10_000 }).catch(() => {});
check("pasting an image adds a visible thumbnail", (await box.locator(".capture-thumb").count()) === 1 && (await box.locator(".capture-thumb img").first().isVisible()));
check("the pasted image does not go into the text", (await area.inputValue()) === "");
await area.fill("この欄がずれています");
await p.screenshot({ path: `${SP}/rp871-paste.png` });
await box.getByRole("button", { name: "返信", exact: true }).click();
await p.locator(".app-toast", { hasText: "写真 1枚を添えた" }).waitFor({ timeout: 15_000 }).catch(() => {});
const c1 = await comments(t.id);
check("the reply has the text and the photo note", c1.some((x) => x.startsWith("この欄がずれています") && x.includes("📎 写真 1枚を添えました")), JSON.stringify(c1));
check("the photo is saved on the task", (await photosOf(t.id)).length === 1, String((await photosOf(t.id)).length));

// 2. 欄を開いてから別の窓でスクショを撮り、戻って Ctrl+V で貼る(本物のクリップボード。読み直しの15秒をまたぐ)
const t2 = await newTask("RP871 戻ってから貼る");
await p.reload();
const box2 = await openReply(t2.id);
await p.evaluate(() => {
  Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("blur"));
});
await p.evaluate(async () => {
  const c = document.createElement("canvas");
  c.width = 200;
  c.height = 120;
  const g = c.getContext("2d");
  g.fillStyle = "#d04040";
  g.fillRect(0, 0, 100, 120);
  g.fillStyle = "#4040d0";
  g.fillRect(100, 0, 100, 120);
  const blob = await new Promise((res) => c.toBlob(res, "image/png"));
  await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
});
await p.evaluate(() => {
  Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("focus"));
});
await p.waitForTimeout(16_000);
check("after coming back, the reply box keeps the cursor", await box2.locator("textarea").evaluate((el) => el === document.activeElement));
await p.keyboard.press("Control+V");
await box2.locator(".capture-thumb").first().waitFor({ timeout: 10_000 }).catch(() => {});
check("Ctrl+V from the real clipboard adds a thumbnail", (await box2.locator(".capture-thumb").count()) === 1, String(await box2.locator(".capture-thumb").count()));
await box2.getByRole("button", { name: "やめる" }).click();

// 3〜5. 貼り付けの中身を作って送る(files が空で items にだけ画像がある・何も無い・文だけ)
const t3 = await newTask("RP871 届いた形");
await p.reload();
const box3 = await openReply(t3.id);
const area3 = box3.locator("textarea");
const pasteShaped = (shape, url = null) =>
  area3.evaluate(
    async (el, [s, u]) => {
      const file = u ? new File([await (await fetch(u)).blob()], "image.png", { type: "image/png" }) : null;
      const data = {
        files: [],
        items: file ? [{ kind: "file", type: "image/png", getAsFile: () => file }] : [],
        types: s.types,
        getData: (t) => (t === "text/plain" ? s.text ?? "" : ""),
      };
      const ev = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(ev, "clipboardData", { value: data });
      el.dispatchEvent(ev);
      return ev.defaultPrevented;
    },
    [shape, url]
  );
const notice = box3.locator(".photo-picks-error");
await pasteShaped({ types: ["text/html"] });
await notice.waitFor({ timeout: 5_000 }).catch(() => {});
check("a paste with no image says what arrived", ((await notice.textContent().catch(() => "")) ?? "").includes("届いた形: text/html"), await notice.textContent().catch(() => ""));
check("the notice points to the photo button", ((await notice.textContent().catch(() => "")) ?? "").includes("「写真」のボタン"));
await p.screenshot({ path: `${SP}/rp871-notice.png` });
const prevented = await pasteShaped({ types: ["Files"] }, await drawPng("items"));
await box3.locator(".capture-thumb").first().waitFor({ timeout: 10_000 }).catch(() => {});
check("an image only in items is attached", prevented && (await box3.locator(".capture-thumb").count()) === 1, String(await box3.locator(".capture-thumb").count()));
check("attaching an image clears the notice", (await notice.count()) === 0);
await pasteShaped({ types: ["text/plain"], text: "ふつうの文" });
check("pasting plain text shows no notice", (await notice.count()) === 0);

check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
if (fail) {
  console.log(`FAILED ${fail}`);
  process.exit(1);
}
console.log("ALL PASS");
