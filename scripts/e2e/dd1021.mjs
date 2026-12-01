import { chromium } from "playwright-core";
// #1021: 予定日を締切より後へ動かしたら、締切も同じ日に揃える。scripts/e2e/run.sh から起動する
// - 詳細の「+1w」で締切より後にすると、締切も揃い、欄に新しい締切が出て、知らせに「取り消す」が付く
// - 取り消すと締切だけ元に戻る(予定日はそのまま)
// - 締切より前の日なら、締切は動かず、知らせも出ない
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const H = { Cookie: COOKIE, "content-type": "application/json", origin: B };
const req = async (m, p, b) => { const r = await fetch(B + p, { method: m, headers: H, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };
// 日本時間の日付(run.sh が TZ=Asia/Tokyo で動かす)
const day = (n) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const md = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const server = async (id) => (await req("GET", `/api/tasks/${id}`)).json;

const a = (await req("POST", "/api/tasks", { title: "DD1021 見積もりを出す", status: "todo", scheduledDate: day(0), dueDate: day(2) })).json.task;
const b = (await req("POST", "/api/tasks", { title: "DD1021 余裕のある物", status: "todo", scheduledDate: day(0), dueDate: day(10) })).json.task;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const open = async (vp, id, extra = {}) => {
  const ctx = await browser.newContext({ viewport: vp, timezoneId: "Asia/Tokyo", ...extra });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(B + "/todo");
  await p.waitForTimeout(800);
  await openIn(p, id);
  return { ctx, p };
};
const openIn = async (p, id) => {
  await p.evaluate((tid) => window.dispatchEvent(new CustomEvent("todo:open-task", { detail: { id: tid } })), id);
  await p.locator(".task-modal .modal-head").waitFor({ timeout: 10_000 });
  await p.waitForTimeout(900);
};
const dueInput = (p) => p.locator('.task-modal .meta-chip[title^="締切"] input[type=date]');

try {
  const { ctx, p } = await open({ width: 1280, height: 900 }, a.id);

  // 1. +1w で締切より後にすると、締切も揃う
  await p.locator(".task-modal .due-quick button", { hasText: "+1w" }).click();
  const toast = p.locator(".app-toast", { hasText: "予定に合わせて、締切も" });
  await toast.waitFor({ timeout: 6000 }).catch(() => {});
  check("1 知らせが出る", (await toast.count()) === 1 && ((await toast.textContent()) ?? "").includes(`${md(day(7))} に動かしました`), (await toast.textContent().catch(() => "")) ?? "");
  const s1 = await server(a.id);
  check("1 予定日と締切が同じ日になる", s1.task.scheduledDate === day(7) && s1.task.dueDate === day(7), JSON.stringify([s1.task.scheduledDate, s1.task.dueDate]));
  check("1 欄の締切も新しい日", (await dueInput(p).inputValue()) === day(7), await dueInput(p).inputValue());
  const noted = (s1.activity ?? []).some((x) => x.action === "comment" && JSON.parse(x.detail ?? "{}").text === `📅 予定を動かしたため締切を ${day(7).slice(5).replace("-", "/")} に変更`);
  check("1 記録が残る", noted);
  await p.screenshot({ path: `${SP}/dd1021-pc.png` });

  // 2. 取り消すと、締切だけ元に戻る
  await toast.getByRole("button", { name: "取り消す" }).click();
  await p.waitForTimeout(1800);
  const s2 = await server(a.id);
  check("2 取り消すと締切が戻る(予定日はそのまま)", s2.task.dueDate === day(2) && s2.task.scheduledDate === day(7), JSON.stringify([s2.task.scheduledDate, s2.task.dueDate]));
  check("2 欄の締切も戻る", (await dueInput(p).inputValue()) === day(2), await dueInput(p).inputValue());

  // 3. 締切より前の日なら、締切は動かず、知らせも出ない
  await p.locator(".task-modal .modal-close").click();
  await p.waitForTimeout(500);
  await openIn(p, b.id);
  await p.locator(".task-modal .due-quick button", { hasText: "明日" }).click();
  await p.waitForTimeout(1800);
  const s3 = await server(b.id);
  check("3 締切より前なら締切は動かない", s3.task.scheduledDate === day(1) && s3.task.dueDate === day(10), JSON.stringify([s3.task.scheduledDate, s3.task.dueDate]));
  check("3 知らせは出ない", (await p.locator(".app-toast", { hasText: "予定に合わせて、締切も" }).count()) === 0);
  await ctx.close();
} finally {
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" / "));
console.log(fail === 0 ? "ALL PASS" : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
