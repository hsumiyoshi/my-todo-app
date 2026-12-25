import { chromium } from "playwright-core";
// #1716 タスクを読まない AI(聞き取りAI など)は、担当に選べない。選択肢に出ず、手で入れても、変える前に訳が出る
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
let fail = 0;
const check = (n, ok, info = "") => {
  if (!ok) fail++;
  console.log(ok ? "PASS" : "FAIL", n, info);
};
const errors = [];
const post = (actor, body) =>
  fetch(`${B}/api/tasks`, { method: "POST", headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": actor, "Content-Type": "application/json" }, body: JSON.stringify(body) });

// 3つの AI が最近動いた事にする(選択肢は、最近動いた名前から作る)
const human = { assigneeType: "human", steps: ["窓口で書類を出す"] };
for (const id of ["claude-code:voice", "claude-code:suggest", "claude-code:nt1716"]) check(`setup: ${id}`, (await post(id, { title: `NT1716 ${id}`, ...human })).status === 201);
const refused = await post("claude-code:nt1716", { title: "NT1716 頼む", assigneeType: "ai", assigneeId: "claude-code:voice" });
const why = (await refused.json()).error ?? "";
check("AI からの名指しは、訳と頼む先を返して断る", refused.status === 400 && why.includes("聞き取りAI") && why.includes("claude-code:app-dev"), why);
const own = await (await post("claude-code:voice", { title: "NT1716 誰かに", assigneeType: "ai", steps: ["調べる"] })).json();
check("聞き取りAI が作った AI の担当の物は、共有プールに入る", own.task?.assigneeType === "ai" && own.task.assigneeId === null, JSON.stringify(own).slice(0, 120));

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  for (const [name, vp] of [["スマホ", { width: 390, height: 844 }], ["PC", { width: 1280, height: 900 }]]) {
    const ctx = await browser.newContext({ viewport: vp, timezoneId: "Asia/Tokyo" });
    await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
    const cookie = (await ctx.cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
    const made = await (await fetch(`${B}/api/tasks`, { method: "POST", headers: { Cookie: cookie, origin: B, "content-type": "application/json" }, body: JSON.stringify({ title: `NT1716 ${name}`, status: "todo" }) })).json();
    const p = await ctx.newPage();
    p.on("pageerror", (e) => errors.push(String(e)));
    await p.goto(`${B}/tasks/${made.task.id}`);
    const pick = p.locator("select", { has: p.locator('option[value="human"]') }).first();
    await pick.locator('option[value="ai:claude-code:nt1716"]').waitFor({ state: "attached", timeout: 10_000 });
    const values = await pick.locator("option").evaluateAll((os) => os.map((o) => o.value));
    check(`${name}: 選択肢に、タスクを読まない AI が無い`, !values.includes("ai:claude-code:voice") && !values.includes("ai:claude-code:suggest"), values.join(" "));
    const said = [];
    p.on("dialog", (d) => (d.type() === "prompt" ? d.accept("claude-code:voice") : (said.push(d.message()), d.accept())));
    await pick.selectOption("__other_ai__");
    await p.waitForTimeout(800);
    check(`${name}: 手で入れると、訳が出る`, said.length === 1 && said[0].includes("タスクを読みません"), said.join("/"));
    const now = await (await fetch(`${B}/api/tasks/${made.task.id}`, { headers: { Cookie: cookie } })).json();
    check(`${name}: 担当は自分のまま`, now.task.assigneeType === "human" && (await pick.inputValue()) === "human");
    await ctx.close();
  }
} finally {
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | ").slice(0, 300));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
