import { chromium, devices } from "playwright-core";
// #886: スマホのタスクの詳細で、報告の枠が画面の幅を越えないこと。
// 長いリンク・長いコード・表を含む報告で、枠が中の一番長い物に合わせて広がり、文と「完了にする」などの右が切れていた。
// ページで開いた時と、一覧から重ねて開いた時の両方を見る。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const H = (ai) => (ai ? { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": ai } : { Cookie: COOKIE, "content-type": "application/json", origin: B });
const req = async (m, p, b, ai) => { const r = await fetch(B + p, { method: m, headers: H(ai), body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };
const AI = "claude-code:haruki";

// 見本の報告(作り物の文)。長い一文・入れ子の箇条書き・長いリンク・長いコード・表
const report = [
  "何の話か: #1 (見本の文。ここは長い一文で、画面の幅を越える長さにしてみます。折り返すかを見ます)",
  "",
  "## したこと",
  "1. 11/28 の日(#1)に、見る所を2つ足しました",
  "   - この作業の「データ」と「止まった記録」を見る",
  "2. 選ぶ段(#1)に、材料の在りかを書きました",
  "",
  "## 材料の在りか",
  "- 研究ノート: https://github.com/example/company/blob/main/research/notes/domain-03-physical-ai-knowledge-base-2026-11.md (§4)",
  "- 表: `docs/research/master-table-for-the-physical-ai-review-and-other-very-long-names.md`",
  "",
  "| 項目 | 中身 | 備考 |",
  "|---|---|---|",
  "| 長い列 | とても長い文がここに入ります。とても長い文がここに入ります | もう1列 |",
].join("\n");
const t = (await req("POST", "/api/tasks", { title: "PH886 長いリンクの報告", status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;
await req("PATCH", `/api/tasks/${t.id}`, { status: "doing" }, AI);
check("0 報告を出せる", (await req("PATCH", `/api/tasks/${t.id}`, { status: "done", report }, AI)).status === 200);

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ ...devices["iPhone 14 Pro Max"] });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
p.on("pageerror", (e) => errors.push(String(e)));
/** 画面の右へはみ出した物(表とコードの囲みは、中で横に送れるので除く) */
const overflow = () =>
  p.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    return [...document.querySelectorAll(".detail-question, .detail-question *")]
      .filter((el) => !el.closest(".md-table-wrap") && !el.closest("pre"))
      .filter((el) => el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().right > vw + 1)
      .slice(0, 4)
      .map((el) => `${el.tagName}.${el.className}`.slice(0, 60) + " r=" + Math.round(el.getBoundingClientRect().right));
  });
const buttonsFit = (where = ".detail-question.report") =>
  p.evaluate((root) => {
    const vw = document.documentElement.clientWidth;
    const bs = [...document.querySelectorAll(`${root} .question-option`)];
    return bs.length === 4 && bs.every((b) => b.getBoundingClientRect().right <= vw);
  }, where);

// 1. ページで開く
await p.goto(`${B}/tasks/${t.id}`);
await p.locator(".detail-question.report").waitFor({ timeout: 15_000 });
const o1 = await overflow();
check("1 ページ: 報告の枠が画面の幅に収まる", o1.length === 0, JSON.stringify(o1));
check("1 ページ: 4つの選ぶボタンが画面に収まる", await buttonsFit());
const link = await p.locator(".detail-question.report a.long-url").evaluate((el) => ({ w: el.getBoundingClientRect().width, sw: el.scrollWidth, vw: document.documentElement.clientWidth }));
check("1 ページ: 長いリンクは枠の中で「…」に縮む", link.w < link.vw && link.sw > link.w, JSON.stringify(link));

// 2. 一覧から重ねて開く(人間の絵と同じ形)
await p.goto(`${B}/`);
await p.waitForTimeout(1500);
await p.evaluate((id) => window.dispatchEvent(new CustomEvent("todo:open-task", { detail: { id } })), t.id);
// 報告は、下の帯を押すとせり上がる面に出る(#1758)。開いた指で続けて押した物は1.5秒捨てるので、待つ
await p.locator(".ask-bar-open").click();
await p.locator(".ask-sheet.open .detail-question.report").waitFor({ timeout: 15_000 });
await p.waitForTimeout(1_600);
const o2 = await overflow();
check("2 重ねて開く: 報告の枠が画面の幅に収まる", o2.length === 0, JSON.stringify(o2));
// 返事は、面の下に留まる。畳んだ所を開くと4つ出る
await p.locator(".reply-dock-toggle").click();
await p.locator(".reply-dock .question-option").nth(3).waitFor({ timeout: 5_000 });
check("2 重ねて開く: 4つの選ぶボタンが画面に収まる", await buttonsFit(".reply-dock"));
await p.screenshot({ path: `${SP}/ph886-modal.png` });

await browser.close();
check("ページのエラーが無い", errors.length === 0, errors.join(" | ").slice(0, 200));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
