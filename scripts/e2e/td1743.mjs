import { chromium } from "playwright-core";
// #1743: 報告に付いた「題名の案」と「合流した元のタスク」を、人間が1回押して済ませる。
// 確かめる事:
// - AI の画面とタスクの窓に、案と元のタスクの題名が出る。題名を押すと、元のタスクが開く
// - 「この題名にする」で直り、「取り消す」で前の題名に戻る
// - 「○件をまとめて完了にする」で元のタスクが完了になり、「取り消す」で戻る
// - 長い題名でも、スマホの幅(320・390)で横にはみ出さない。押す所は高さ32px以上
// - 済んだ物は、押せない形で同じ場所に残る。続けて同じ所を押しても、下の「完了にする」に当たらない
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
const ME = "claude-code:app-dev";

const login = await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
const human = async (method, path, data) => {
  const r = await fetch(`${B}${path}`, { method, headers: { Cookie: cookie, "content-type": "application/json" }, body: data ? JSON.stringify(data) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const mcp = async (name, args) => {
  const text = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": ME, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  const res = JSON.parse(line.slice(5)).result;
  return res.isError ? { error: res.content[0].text } : JSON.parse(res.content[0].text);
};
const mk = async (title) => (await human("POST", "/api/tasks", { title, status: "todo", assigneeType: "ai", assigneeId: ME })).json.task;
const get = async (id) => (await human("GET", `/api/tasks/${id}`)).json.task;
const REPORT = "## 何の話か\n棚を選ぶ件です。話は色の事に変わりました。\n\n## あなたの分\nあなたの分は、ありません";
const IDEA = "TD1743 棚の色を、壁と床に合わせて白・木・黒の3つから選ぶ";

const keep = await mk("TD1743 棚を買う");
const old1 = await mk("TD1743 棚の幅と奥行きを、置く場所の3か所でそれぞれ測って紙に書いておく");
const old2 = await mk("TD1743 棚の店を探す");
const bad = await mcp("complete_task", { id: keep.id, purpose: "題名の案を試すため", report: REPORT, merged_from: [999999] });
check("無い番号の報告は、直し方つきで断る", /見つかりません: 999999/.test(bad.error ?? ""), String(bad.error).slice(0, 120));
const ok = await mcp("complete_task", { id: keep.id, purpose: "題名の案を試すため", report: REPORT, title_idea: IDEA, merged_from: [old1.seq, `#${old2.seq}`] });
check("AI は、案と元のタスクを付けて報告できる", !ok.error, String(ok.error ?? ""));
check("人間の題名は、まだ変わらない", (await get(keep.id)).title === "TD1743 棚を買う");

const b = await chromium.launch();
const open = async (viewport, dark = false) => {
  const ctx = await b.newContext({ viewport, colorScheme: dark ? "dark" : "light", hasTouch: viewport.width < 800, isMobile: viewport.width < 800 });
  const [name, value] = cookie.split("=");
  await ctx.addCookies([{ name, value, url: B }]);
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(e.message));
  return p;
};
const fits = (p) =>
  p.evaluate(() => {
    const box = document.querySelector(".report-tidy");
    const r = box.getBoundingClientRect();
    const buttons = [...box.querySelectorAll("button")].map((x) => x.getBoundingClientRect());
    return {
      page: document.documentElement.scrollWidth <= innerWidth,
      box: r.left >= 0 && r.right <= innerWidth + 0.5 && box.scrollWidth <= box.clientWidth + 1,
      inside: buttons.every((x) => x.left >= r.left - 0.5 && x.right <= r.right + 0.5),
      tall: buttons.every((x) => x.height >= 32),
    };
  });

for (const [w, h, dark] of [[390, 844, false], [320, 640, true], [1280, 900, false]]) {
  const p = await open({ width: w, height: h }, dark);
  await p.goto(`${B}/tasks/${keep.id}`);
  await p.waitForSelector(".report-tidy");
  await p.locator(".report-tidy").scrollIntoViewIfNeeded();
  const f = await fits(p);
  check(`${w}px: 窓の中に収まり、押す所は32px以上`, Object.values(f).every(Boolean), JSON.stringify(f));
  await p.screenshot({ path: `${SP}/td1743-${w}.png` });
  await p.context().close();
}

// AI の画面
const a = await open({ width: 390, height: 844 });
await a.goto(`${B}/ai`);
await a.getByRole("tab", { name: "開発AI" }).click();
const card = a.locator(`#ai-thread-${keep.id} .report-tidy`);
await card.waitFor();
check("AI の画面にも出る", (await card.innerText()).includes(IDEA) && (await card.innerText()).includes(`#${old1.seq}`));
await card.scrollIntoViewIfNeeded();
await a.screenshot({ path: `${SP}/td1743-ai.png` });
await a.context().close();

const p = await open({ width: 390, height: 844 });
await p.goto(`${B}/tasks/${keep.id}`);
await p.waitForSelector(".report-tidy");
await p.locator(".report-tidy-open").nth(1).click();
await p.waitForFunction((t) => [...document.querySelectorAll(".task-modal textarea, .task-modal input, .task-modal h2")].some((x) => (x.value ?? x.textContent).includes(t)), "TD1743 棚の店を探す").catch(() => {});
check("元のタスクの題名を押すと、そのタスクが開く", await p.evaluate((t) => [...document.querySelectorAll(".task-modal textarea, .task-modal input, .task-modal h2")].some((x) => (x.value ?? x.textContent).includes(t)), "TD1743 棚の店を探す"));

await p.goto(`${B}/tasks/${keep.id}`);
await p.waitForSelector(".report-tidy");
const renameBtn = p.getByRole("button", { name: "この題名にする" });
await renameBtn.scrollIntoViewIfNeeded();
check("今の題名と、案を並べて比べられる", (await p.locator(".report-tidy").innerText()).includes("今の題名: TD1743 棚を買う"));
const at = await renameBtn.boundingBox();
const spot = [at.x + at.width / 2, at.y + at.height / 2];
await renameBtn.click();
await p.getByText("題名を直しました").waitFor();
check("押すと、題名が直る", (await get(keep.id)).title === IDEA);
await p.getByRole("button", { name: "✔ 直しました" }).waitFor();
check("直した案は、押せない形で残る。前の題名も読める", (await p.getByRole("button", { name: "✔ 直しました" }).isDisabled()) && (await p.locator(".report-tidy").innerText()).includes("前の題名: TD1743 棚を買う"));
await p.waitForTimeout(1500);
const under = await p.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest("button")?.textContent ?? "", spot);
check("続けて同じ所を押しても、別のボタンに当たらない", under === "✔ 直しました", under);
await p.getByRole("button", { name: "取り消す" }).click();
await p.getByText("前の題名に戻しました").waitFor();
check("取り消すと、前の題名に戻る", (await get(keep.id)).title === "TD1743 棚を買う");

await p.getByRole("button", { name: "2件をまとめて完了にする" }).click();
await p.getByText("合流した2件を完了にしました").waitFor();
check("元のタスクが2件とも完了になる。合流先はそのまま", (await get(old1.id)).status === "done" && (await get(old2.id)).status === "done" && (await get(keep.id)).status === "doing");
await p.getByRole("button", { name: "取り消す" }).last().click();
await p.getByText("2件を元に戻しました").waitFor();
check("取り消すと、2件とも戻る", (await get(old1.id)).status === "todo" && (await get(old2.id)).status === "todo");
await p.getByRole("button", { name: "2件をまとめて完了にする" }).click();
await p.getByRole("button", { name: "✔ 完了にしました" }).waitFor();
check("閉じた後は、押せない形で残る", (await p.getByRole("button", { name: "✔ 完了にしました" }).isDisabled()) && (await get(old1.id)).status === "done");
await p.reload();
await p.waitForSelector(".report-tidy, .detail-question.report");
await p.waitForTimeout(500);
check("読み直すと、済んだ行は出ない", (await p.locator(".report-tidy-open").count()) === 0);

// 合流が1件の時は、番号を出す(下の「完了にする」と取り違えない)
const one = await mk("TD1743 机を買う");
const src = await mk("TD1743 机の高さを決める");
await mcp("complete_task", { id: one.id, purpose: "題名の案を試すため", report: REPORT, merged_from: [src.seq] });
await p.goto(`${B}/tasks/${one.id}`);
await p.getByRole("button", { name: `#${src.seq} を完了にする` }).click();
await p.getByText("合流した1件を完了にしました").waitFor();
check("1件の時は、番号つきのボタンで閉じる。合流先は開いたまま", (await get(src.id)).status === "done" && (await get(one.id)).status === "doing");
await p.context().close();

const key = await fetch(`${B}/api/tasks/${keep.id}/tidy`, { method: "POST", headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": ME, "content-type": "application/json" }, body: JSON.stringify({ action: "title", title: IDEA }) });
check("AI の鍵では使えない", key.status === 403, String(key.status));
check("画面のエラーが無い", errors.length === 0, errors.join(" / "));
await b.close();
console.log(fail === 0 ? "ALL PASS" : `${fail} FAIL`);
process.exit(fail === 0 ? 0 : 1);
