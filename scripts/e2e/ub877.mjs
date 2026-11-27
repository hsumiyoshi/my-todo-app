import { chromium } from "playwright-core";
// #877: AI の急ぎの知らせ(alert_human)が、どの画面でも一番上に赤い帯で出て、「見た」を押すまで残る。
// 帯から関わるタスクを開ける。スマホの幅でも横にはみ出さない。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const H = { Cookie: COOKIE, "content-type": "application/json", origin: B };
const req = async (m, p, b) => { const r = await fetch(B + p, { method: m, headers: H, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };
const BIZ = "claude-code:haruki";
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

const t = (await req("POST", "/api/tasks", { title: "UB877 取引の見張り", status: "todo", assigneeType: "ai", assigneeId: BIZ })).json.task;

// 0. MCP の道具で出す。人間は出せない(帯の「見た」は人間だけ)
const r = await mcp(BIZ, "alert_human", { task_id: t.id, text: "損の線まで残り20ドルです\n含み損と線の値を書きます" });
check("0 alert_human で出せる・残りの数が返る", r.alert?.id > 0 && r.remaining === 4, JSON.stringify(r).slice(0, 120));
const aiSeen = await fetch(`${B}/api/urgent/${r.alert.id}/seen`, { method: "POST", headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": BIZ } });
check("0 AI は「見た」を押せない", aiSeen.status === 403, String(aiSeen.status));

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const errors = [];
for (const [name, vp] of [["PC", { width: 1280, height: 900 }], ["スマホ", { width: 390, height: 844 }]]) {
  const ctx = await browser.newContext({ viewport: vp });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  for (const path of ["/", "/ai", "/timeline"]) {
    await p.goto(B + path);
    const band = p.locator(".alert-band");
    await band.waitFor({ timeout: 10_000 }).catch(() => {});
    const text = (await band.textContent().catch(() => "")) ?? "";
    check(`1 ${name} ${path}: 帯が出る(だれ・1行目・タスク)`, text.includes("急ぎ: 事業AI") && text.includes("損の線まで残り20ドルです") && !text.includes("含み損と線の値") && text.includes("UB877 取引の見張り"), text.slice(0, 100));
    // 本文の一番上にある(ほかの欄より前)
    const first = await p.evaluate(() => {
      const inner = document.querySelector(".content-inner");
      const kids = [...(inner?.children ?? [])].filter((el) => el.getBoundingClientRect().height > 0);
      return kids[0]?.className ?? "";
    });
    check(`1 ${name} ${path}: 本文の一番上`, first.includes("alert-band"), first);
    const wide = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(`1 ${name} ${path}: 横にはみ出さない`, wide <= 0, String(wide));
  }
  if (name === "スマホ") await p.screenshot({ path: new URL("./out/ub877-phone.png", import.meta.url).pathname });
  await ctx.close();
}

// 2. 帯からタスクを開ける。「見た」を押すと消え、読み直しても戻らない
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(B + "/");
  const band = p.locator(".alert-band");
  await band.waitFor({ timeout: 10_000 });
  await band.getByRole("button", { name: /UB877 取引の見張り を開く/ }).click();
  const modal = p.locator(".modal-overlay").first();
  await modal.waitFor({ timeout: 10_000 }).catch(() => {});
  // 履歴はタスクを読み込んでから出る
  await modal.getByText("🚨 急ぎの知らせ", { exact: false }).first().waitFor({ timeout: 10_000 }).catch(() => {});
  const mtext = (await modal.textContent().catch(() => "")) ?? "";
  check("2 帯からタスクが開く・履歴に知らせが残る", mtext.includes("UB877 取引の見張り") && mtext.includes("🚨 急ぎの知らせ"), mtext.slice(0, 80));
  await p.keyboard.press("Escape");
  await band.getByRole("button", { name: "見た", exact: true }).click();
  await p.waitForTimeout(500);
  check("2 「見た」で帯が消える", (await p.locator(".alert-band").count()) === 0);
  await p.reload();
  await p.waitForTimeout(1500);
  check("2 読み直しても戻らない", (await p.locator(".alert-band").count()) === 0);
  const list = (await req("GET", "/api/urgent")).json?.alerts ?? [];
  check("2 見た知らせは一覧から外れる", !list.some((a) => a.id === r.alert.id));
  await ctx.close();
}

check("ページのエラーが無い", errors.length === 0, errors.join(" | ").slice(0, 200));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
