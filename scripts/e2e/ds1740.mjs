import { chromium } from "playwright-core";
// #1740: 説明を、開いてすぐ読める見え方にする(字の大きさ・見出しの目印・引用の囲み)。
// #1741: 表の短い列を、スマホで1文字ずつ折り返さない。説明・コメント・報告の3か所で確かめる。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];

const req = async (method, path, data) =>
  (await fetch(`${B}${path}`, { method, headers: { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": "e2e:seed" }, body: data ? JSON.stringify(data) : undefined })).json();
const mcp = async (name, args) => {
  const text = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "e2e:seed", "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  const res = JSON.parse(text.split("\n").find((l) => l.startsWith("data:")).slice(5)).result;
  return res.isError ? { error: res.content[0].text } : JSON.parse(res.content[0].text);
};

const TWO = [
  "| | |",
  "|---|---|",
  "| **使う候補** | **3/4(木)11:00〜12:00** と **3/5(金)10:00〜12:00 の中の1時間**。暦は空き(ほかの予定は、こちらからは見えません) |",
  "| 過ぎた候補 | 2月の分は、全部 |",
  "| 外した候補 | 3/4 の 16:00〜 と 3/5 の 14:00〜(直前か途中に、別の予定が有ります) |",
].join("\n");
const THREE = [
  "| 見えた物 | やる事 | 理由 |",
  "|---|---|---|",
  "| 赤い字が出た | 画面を閉じて、もう一度開く。それでも出る時は、係に知らせる | 前の回の書きかけが残っている事がある |",
  "| 何も出ない | 1分待つ | 読み込みに時間がかかる |",
].join("\n");
const LINKS = [
  "| 名前 | 先 |",
  "|---|---|",
  "| 長い物 | https://example.com/a/very/long/path/that/keeps/going/and/going/and/going/0123456789/abcdefg |",
  "| 名前つき | [資料のページ](https://example.com/b) と `npm run build && cp -r .next/static x` |",
].join("\n");
const WIDE = [
  "| 名前 | 広さ | 値段 | 駅から | 階 | 日当たり | メモ |",
  "|---|---|---|---|---|---|---|",
  "| 部屋A | 45平米 | 9万円 | 10分 | 3階 | 南向き | 床が新しい。鍵は2本。駅に近いが、線路の音がする |",
].join("\n");
const TABLES = [TWO, THREE, LINKS, WIDE].join("\n\n");

const { task } = await req("POST", "/api/tasks", {
  title: "DS1740 説明の見え方",
  status: "todo",
  assigneeType: "ai",
  description: ["# 何の話か", "> **棚の札**を直す話です", "", "ふつうの段落です。", "", "## 手順", "1. 端末を開く", "2. 札を貼る", "", "### 細かい事", TABLES].join("\n"),
});
await mcp("claim_task", { task_id: task.id });
await mcp("update_task", { id: task.id, status: "doing" });
const c = await mcp("add_comment", { id: task.id, text: `表の見本です\n\n${TABLES}` });
check("the AI commented", !c.error, JSON.stringify(c).slice(0, 120));
// 長い文の入った表は、MCP の報告では受け付けない(#1742)。前からある報告の見え方を見るため、REST で出す
const r = await req("PATCH", `/api/tasks/${task.id}`, { status: "done", report: `## 何の話か\n札の件です。\n\n${TWO}\n\nあなたの分は、ありません。` });
check("the AI reported", !!r.task?.reportedAt, JSON.stringify(r).slice(0, 160));

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
/** 表の1列目の、折り返した欄(行の数が2以上の物)。wraps は、表の囲みごとの、横に送れる幅 */
const readTables = (root) =>
  root.evaluate((el) => {
    const lines = (cell) => {
      const range = document.createRange();
      range.selectNodeContents(cell);
      return new Set([...range.getClientRects()].filter((q) => q.width > 0).map((q) => Math.round(q.top / 4))).size;
    };
    const wraps = [...el.querySelectorAll(".md-table-wrap")];
    return {
      count: wraps.length,
      heads: wraps.map((w) => w.querySelectorAll("thead").length),
      broken: wraps.flatMap((w) => [...w.querySelectorAll("tr > :first-child")]).filter((q) => lines(q) > 1).map((q) => q.textContent),
      over: wraps.map((w) => w.scrollWidth - w.clientWidth),
      tallest: wraps.map((w) => Math.max(...[...w.querySelectorAll("td")].map(lines))),
    };
  });

for (const [name, width, scheme] of [["phone", 390, "light"], ["small phone", 320, "dark"], ["PC", 1280, "light"]]) {
  const phone = width < 700;
  const ctx = await browser.newContext({ viewport: { width, height: 844 }, isMobile: phone, hasTouch: phone, colorScheme: scheme });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${B}/tasks/${task.id}`);
  const desc = p.locator(".desc-render").first();
  await desc.locator(".md-table").first().waitFor({ timeout: 10_000 });
  const comment = p.locator(".comment-card", { hasText: "表の見本です" });
  await comment.waitFor({ timeout: 10_000 });
  const report = p.locator(".detail-question.report").first();
  await report.locator(".md-table").first().waitFor({ timeout: 10_000 });

  // #1741: 表
  for (const [where, root, n] of [["description", desc, 4], ["comment", comment, 4], ["report", report, 1]]) {
    const t = await readTables(root);
    check(`${name}: every table in the ${where} is there`, t.count === n, JSON.stringify(t));
    check(`${name}: short first cells in the ${where} stay on one line`, t.broken.length === 0, JSON.stringify(t.broken));
    check(`${name}: an empty header row is not shown in the ${where}`, t.heads[0] === 0 && t.heads.slice(1).every((h) => h === 1), JSON.stringify(t.heads));
    check(`${name}: the two-column table in the ${where} fits the width`, t.over[0] <= 0, JSON.stringify(t.over));
    if (n < 4) continue;
    check(`${name}: a long URL does not push the ${where} table sideways`, t.over[2] <= 0, JSON.stringify(t.over));
    if (width >= 390) check(`${name}: three columns in the ${where} fit the width`, t.over[1] <= 0, JSON.stringify(t.over));
    check(`${name}: only the many-column table in the ${where} scrolls sideways`, phone ? t.over[3] > 0 : t.over[3] <= 0, JSON.stringify(t.over));
    check(`${name}: the many-column table in the ${where} is not tall and thin`, t.tallest[3] <= 5, JSON.stringify(t.tallest));
  }

  // #1740: 説明の見え方
  const look = await desc.evaluate((el) => {
    const px = (q, prop) => Number.parseFloat(getComputedStyle(q)[prop]);
    const [h1, h2, h3] = [".md-h1", ".md-h2", ".md-h3"].map((s) => el.querySelector(s));
    const para = [...el.querySelectorAll(".comment-body > p")].find((q) => q.textContent === "ふつうの段落です。");
    const quote = el.querySelector("blockquote");
    return {
      text: px(para, "fontSize"),
      sameInk: getComputedStyle(para).color === getComputedStyle(document.body).color,
      comment: px(document.querySelector(".comment-card .comment-body"), "fontSize"),
      title: px(document.querySelector(".title-input"), "fontSize"),
      heads: [h1, h2, h3].map((q) => px(q, "fontSize")),
      bars: [h1, h2, h3].map((q) => px(q, "borderLeftWidth")),
      above: h2.getBoundingClientRect().top - para.getBoundingClientRect().bottom,
      quoteBg: getComputedStyle(quote).backgroundColor,
    };
  });
  check(`${name}: the description is larger than a comment and in full ink`, look.text >= 14 && look.text > look.comment && look.sameInk, JSON.stringify(look));
  check(`${name}: headings step down and never pass the task title`, look.heads[0] > look.heads[1] && look.heads[1] > look.heads[2] && look.heads[2] >= look.text && look.heads[0] <= look.title + 0.2, JSON.stringify(look.heads));
  check(`${name}: the first two heading levels carry a mark`, look.bars[0] >= 3 && look.bars[1] >= 3 && look.bars[2] === 0, JSON.stringify(look.bars));
  check(`${name}: a heading stands apart from the text above`, look.above >= 14, String(look.above));
  check(`${name}: a quote is a filled box`, look.quoteBg !== "rgba(0, 0, 0, 0)", look.quoteBg);
  check(`${name}: no sideways overflow of the page`, (await p.evaluate(() => document.documentElement.scrollWidth)) <= width);
  await desc.screenshot({ path: `${SP}/ds1740-${width}.png` });

  // 押すと、同じ大きさの字のまま書ける。書いた文は、元の記号のまま残る
  if (name === "PC") {
    await desc.locator("p", { hasText: "ふつうの段落です。" }).click();
    const box = p.locator("textarea.desc-input");
    await box.waitFor({ timeout: 5_000 });
    check("PC: the editor keeps the reading size", (await box.evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize))) === look.text);
    check("PC: the raw text is unchanged", (await box.inputValue()).includes("| | |\n|---|---|\n| **使う候補** |"));
  }
  await ctx.close();
}

check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
