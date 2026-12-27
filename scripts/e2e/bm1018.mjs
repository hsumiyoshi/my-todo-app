import { chromium } from "playwright-core";
import Database from "better-sqlite3";
// #1018: 事業AI が、ブックマークを新しく保てるようにする。scripts/e2e/run.sh から起動する
// - 作業用の子(親の名前-札)が、親の足したブックマークを読み・直せる
// - complete_task の返り値に、そのタスクに結び付いたブックマークが出る
// - 棚の入口のカードが、棚の先頭に「入口」の印で出る
// - いまの状態を書いた日がカードに出て、14日より古いと「古い」の印が付く。題名だけ直しても日は進まない
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const DB = process.env.E2E_DB ?? "";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const H = { Cookie: COOKIE, "content-type": "application/json", origin: B };
const req = async (m, p, b) => { const r = await fetch(B + p, { method: m, headers: H, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };
const mcp = async (actor, name, args) => {
  const text = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": actor, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  const res = JSON.parse(line.slice(5)).result;
  return res.isError ? { error: res.content[0].text } : JSON.parse(res.content[0].text);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const BIZ = "claude-code:haruki";
const KID = "claude-code:haruki-w1018";
const REPORT = "## 何の話か\nBM1018 のページを出し直しました。\n\nあなたの分は、ありません。";

// 1. 子は、親の足した物を読み・自分の名前のまま直せる
const task = (await req("POST", "/api/tasks", { title: "BM1018 ページを出し直す", status: "todo", assigneeType: "ai", assigneeId: KID })).json.task;
const door = await mcp(BIZ, "bookmark_add", {
  title: "BM1018 棚の入口", url: "https://claude.ai/artifact/bm1018-door", state: "11/29 の今", shelf: "E1018", entrance: true, task_id: String(task.seq),
});
await wait(5);
const card = await mcp(BIZ, "bookmark_add", { title: "BM1018 新しいカード", url: "https://claude.ai/artifact/bm1018-new", state: "書いたばかり", shelf: "E1018" });
const kidList = await mcp(KID, "bookmark_list", {});
check("1 子から親の物が見える", (kidList.bookmarks ?? []).some((b) => b.id === door.bookmark?.id), JSON.stringify(kidList).slice(0, 160));
const kidFix = await mcp(KID, "bookmark_update", { id: card.bookmark.id, note: "子が足した説明" });
check("1 子が親の物を直せる(名前は子のまま)", kidFix.bookmark?.note === "子が足した説明" && kidFix.bookmark?.updatedBy === `ai:${KID}`, JSON.stringify(kidFix).slice(0, 160));
const other = await mcp("claude-code:private", "bookmark_update", { id: card.bookmark.id, note: "x" });
check("1 ほかの AI は直せない", /見つかりません/.test(other.error ?? ""), JSON.stringify(other).slice(0, 120));

// 2. 報告の返り値に、結び付いたブックマーク
await mcp(KID, "claim_task", { task_id: task.id });
await mcp(KID, "update_task", { id: task.id, status: "doing" });
const done = await mcp(KID, "complete_task", { purpose: "画面の流れを試すため", id: task.id, report: REPORT });
check(
  "2 報告の返り値に結び付いたブックマーク",
  done.bookmarks?.length === 1 && done.bookmarks[0].id === door.bookmark.id && done.bookmarks[0].state === "11/29 の今" && /bookmark_update/.test(done.bookmarkNote ?? ""),
  JSON.stringify(done.bookmarks ?? done).slice(0, 200)
);
const plain = (await req("POST", "/api/tasks", { title: "BM1018 結び付きなし", status: "todo", assigneeType: "ai", assigneeId: KID })).json.task;
await mcp(KID, "claim_task", { task_id: plain.id });
await mcp(KID, "update_task", { id: plain.id, status: "doing" });
const done2 = await mcp(KID, "complete_task", { purpose: "画面の流れを試すため", id: plain.id, report: REPORT });
check("2 結び付きが無ければ出さない", done2.task && done2.bookmarks === undefined && done2.bookmarkNote === undefined, JSON.stringify(done2).slice(0, 120));

// 入口の状態を20日前に書いた事にする(画面で古い印を見るため)
const twentyAgo = new Date(Date.now() - 20 * 86400_000).toISOString();
if (DB) {
  const db = new Database(DB);
  db.prepare("UPDATE bookmarks SET state_at = ? WHERE id = ?").run(twentyAgo, door.bookmark.id);
  db.close();
}
check("0 E2E_DB がある", !!DB);

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const open = async (vp) => {
  const ctx = await browser.newContext({ viewport: vp, timezoneId: "Asia/Tokyo" });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  p.on("dialog", (d) => void d.accept());
  await p.goto(B + "/bookmarks");
  await p.locator(".bm-tile").first().waitFor({ timeout: 15_000 });
  return { ctx, p };
};
const shelf = (p) => p.locator(".bm-shelf", { has: p.locator(".bm-shelf-title", { hasText: "E1018" }) });
const titles = async (p) => (await shelf(p).locator(".bm-tile .bm-title").allTextContents()).map((s) => s.trim());

try {
  const { ctx, p } = await open({ width: 1280, height: 900 });

  // 3. 入口は、前に足した物でも棚の先頭。「入口」の印
  check("3 入口が棚の先頭", (await titles(p)).join("|") === "BM1018 棚の入口|BM1018 新しいカード", JSON.stringify(await titles(p)));
  const doorTile = shelf(p).locator(".bm-tile").first();
  check("3 入口の印と枠", (await doorTile.locator(".bm-tag.entrance").textContent())?.trim() === "入口" && /\bentrance\b/.test((await doorTile.getAttribute("class")) ?? ""));

  // 4. 状態を書いた日。20日前の物は「古い」、今日の物は「今日に書いた」で印なし
  const doorState = (await doorTile.locator(".bm-state").textContent()) ?? "";
  check("4 古い状態に印", /古い/.test(doorState) && (await doorTile.locator(".bm-state.stale").count()) === 1, doorState);
  const newState = (await shelf(p).locator(".bm-tile").nth(1).locator(".bm-state").textContent()) ?? "";
  check("4 今日書いた状態", /今日に書いた/.test(newState) && !/古い/.test(newState), newState);
  const summary = (await p.locator(".bm-summary").textContent()) ?? "";
  check("4 まとめに古い数", /状態が古い\s*1/.test(summary), summary);
  await p.screenshot({ path: `${SP}/bm1018-pc.png`, fullPage: true });

  // 5. 人間が題名だけ直しても、状態の日は進まない(古い印が残る)
  await doorTile.getByRole("button", { name: "直す", exact: true }).click();
  const form = shelf(p).locator(".bm-tile.editing");
  await form.locator("input").nth(1).fill("BM1018 棚の入口(直した)");
  await form.getByRole("button", { name: "直す", exact: true }).click();
  await shelf(p).locator(".bm-tile .bm-title", { hasText: "(直した)" }).waitFor({ timeout: 10_000 });
  const after = (await shelf(p).locator(".bm-tile").first().locator(".bm-state").textContent()) ?? "";
  check("5 題名だけ直すと日は進まない", /古い/.test(after), after);

  // 6. 入口を外すと、新しく足した順に戻る。状態を書き直すと古い印が消える
  await shelf(p).locator(".bm-tile").first().getByRole("button", { name: "直す", exact: true }).click();
  const form2 = shelf(p).locator(".bm-tile.editing");
  await form2.getByLabel("棚の入口にする(棚の先頭に置く)").uncheck();
  await form2.locator("input").nth(5).fill("12/01 に出し直した");
  await form2.getByRole("button", { name: "直す", exact: true }).click();
  await p.waitForFunction(() => document.querySelectorAll(".bm-tile.editing").length === 0, null, { timeout: 10_000 });
  await wait(300);
  check("6 入口を外すと新しい順", (await titles(p)).join("|") === "BM1018 新しいカード|BM1018 棚の入口(直した)", JSON.stringify(await titles(p)));
  const fixedState = (await shelf(p).locator(".bm-tile", { hasText: "(直した)" }).locator(".bm-state").textContent()) ?? "";
  check("6 書き直すと古い印が消える", /12\/01 に出し直した/.test(fixedState) && /今日に書いた/.test(fixedState) && !/古い/.test(fixedState), fixedState);
  await ctx.close();

  // 7. スマホの幅: 横にはみ出さない。状態の日が状態の行に収まる
  const phone = await open({ width: 390, height: 844 });
  const overflow = await phone.p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check("7 スマホで横にはみ出さない", overflow <= 0, String(overflow));
  const box = await shelf(phone.p).locator(".bm-tile").first().locator(".bm-state").boundingBox();
  const tileBox = await shelf(phone.p).locator(".bm-tile").first().boundingBox();
  check("7 状態の行がカードに収まる", !!box && !!tileBox && box.x + box.width <= tileBox.x + tileBox.width + 1, JSON.stringify({ box, tileBox }));
  await phone.p.screenshot({ path: `${SP}/bm1018-phone.png`, fullPage: true });
  await phone.ctx.close();
} finally {
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" / "));
console.log(fail === 0 ? "ALL PASS" : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
