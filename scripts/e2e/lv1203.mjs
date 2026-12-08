import { chromium } from "playwright-core";
// #1203 記録庫の週の集計に、聞き取りを添える(人間が案 C を選んだ)。日ごとの会話の数・録った時間・分類・作ったタスクの表と、
// 聞き取りAIが書く「記録庫に渡す週の要点」(たたんで出す)。集計の設定で、AI に渡すのを止められる。scripts/e2e/run.sh から起動する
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
let rpcId = 1;
/** MCP の道具を、名乗りを替えて呼ぶ */
const mcp = async (actor, name, args) => {
  const text = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": actor, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  const result = JSON.parse(line ? line.slice(5) : text).result;
  return { isError: !!result?.isError, text: result?.content?.[0]?.text ?? "" };
};

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, timezoneId: "Asia/Tokyo", deviceScaleFactor: 1 });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const cookie = (await ctx.cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
  const human = (path, init = {}) => fetch(`${B}${path}`, { ...init, headers: { Cookie: cookie, "content-type": "application/json", ...(init.headers ?? {}) } });
  const key = (await (await human("/api/voice/settings")).json()).key;
  const omiPost = (body) => fetch(`${B}/api/voice/omi?key=${encodeURIComponent(key)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  // ずっと前の週(2025-03-03 の月曜から)に、Omi の会話を2つ。月曜は仕事(25分)、水曜は家族(10分)
  const conv = (id, start, min, category, text) =>
    omiPost({
      id,
      started_at: start,
      finished_at: new Date(Date.parse(start) + min * 60_000).toISOString(),
      transcript_segments: [{ text, speaker: "SPEAKER_00", is_user: true, start: 0, end: 2 }],
      structured: { title: `LV1203 ひみつの題名 ${id}`, overview: "LV1203 ひみつの要約", category, action_items: [], events: [] },
      apps_response: [],
      discarded: false,
    });
  check("setup: Monday's conversation arrived", (await conv("lv-mon", "2025-03-03T09:00:00+09:00", 25, "work", "LV1203 月曜の打ち合わせ")).ok);
  check("setup: Wednesday's conversation arrived", (await conv("lv-wed", "2025-03-05T19:30:00+09:00", 10, "family", "LV1203 水曜の夕食")).ok);

  // 聞き取りAIが月曜の会話からタスクを作った事にする
  const made = await (await human("/api/tasks", { method: "POST", body: JSON.stringify({ title: "LV1203 資料を送る", status: "inbox" }) })).json();
  const task = made.task ?? made;
  check("setup: a task was made", typeof task.id === "string" && typeof task.seq === "number", JSON.stringify(made).slice(0, 120));
  const pending = JSON.parse((await mcp("claude-code:voice", "voice_pending", { limit: 20 })).text).conversations;
  const mon = pending.find((c) => c.startedAt?.startsWith("2025-03-03"));
  check("setup: the voice AI sees Monday's conversation", !!mon);
  const done = await mcp("claude-code:voice", "voice_done", { id: mon?.id, title: "打ち合わせ", summary: "資料を送る", task_ids: [task.id] });
  check("setup: the voice AI attached the task", !done.isError, done.text.slice(0, 120));

  // 記録庫に渡す週の要点。金額は断る
  const money = await mcp("claude-code:voice", "voice_add_digest", { kind: "share", period_start: "2025-03-03", text: "費用は3万円と会話で出た" });
  check("an amount in the shared points is refused", money.isError && money.text.includes("金額"), money.text.slice(0, 120));
  const points = "仕事の相手と、資料の話が会話で出た。\n家族と夕食の話。";
  const added = await mcp("claude-code:voice", "voice_add_digest", { kind: "share", period_start: "2025-03-03", text: points });
  check("the voice AI writes the shared points", !added.isError, added.text.slice(0, 120));
  const appDev = await mcp("claude-code:app-dev", "voice_add_digest", { kind: "share", period_start: "2025-03-03", text: "x" });
  check("other AIs cannot write the shared points", appDev.isError);

  // 人間の画面: 週の集計の「聞き取り」
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${B}/lifelog`);
  await p.getByRole("button", { name: "週の集計" }).click();
  await p.getByLabel("見る週(その日を含む週)").fill("2025-03-05");
  await p.locator(".lifelog-week-range", { hasText: "3/3" }).waitFor({ timeout: 10_000 });
  const table = p.getByRole("table", { name: "聞き取りの会話の数・録った時間・分類・作ったタスク" });
  check("the week shows a 聞き取り table", await table.waitFor({ timeout: 10_000 }).then(() => true, () => false));
  const row = async (i) => (await table.locator("tbody tr").nth(i).locator("td").allTextContents()).join(" | ");
  check("Monday: 1 conversation, 25 minutes, 仕事, the task number", (await row(0)) === `1 | 0:25 | 仕事 1 | #${task.seq}`, await row(0));
  check("Tuesday: nothing", (await row(1)) === "0 | 0:00 | — | —", await row(1));
  check("Wednesday: 家族", (await row(2)) === "1 | 0:10 | 家族 1 | —", await row(2));
  const foot = (await table.locator("tfoot td").allTextContents()).join(" | ");
  // 同じ件数の分類は、名前の順(日本語の並び)
  check("the total adds the days", foot === "2 | 0:35 | 家族 1・仕事 1 | 1件", foot);
  check("the task number links to the task", (await table.getByRole("link", { name: `#${task.seq}` }).getAttribute("href")) === `/tasks/${task.id}`);
  const page = (await p.locator(".lifelog-week").textContent()) ?? "";
  check("no conversation title or summary on the page", !page.includes("ひみつ") && !page.includes("LV1203 月曜"), "");
  const details = p.locator("details.lifelog-voice-points");
  check("the shared points start folded", (await details.getAttribute("open")) === null);
  check("the folded points do not show their text", !(await p.getByText("家族と夕食の話。").isVisible()));
  await details.locator("summary").click();
  check("opening shows the points the voice AI wrote", await p.getByText("家族と夕食の話。").isVisible());
  const wide = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check("the page does not scroll sideways on a phone", wide <= 0, String(wide));
  await p.screenshot({ path: `${SP}/lv1203-week.png`, fullPage: true });

  // AI の読む口: 既定で渡す。設定で止めると、聞き取りの分だけ null
  const read = async () => JSON.parse((await mcp("claude-code:haruki", "lifelog_week", { week: "2025-03-03" })).text);
  const w1 = await read();
  check("the AI reads the counts", w1.voice?.total?.conversations === 2, JSON.stringify(w1.voice?.total));
  check("the AI reads the shared points", w1.voice?.points?.text === points);
  check("the AI does not get titles or summaries", !JSON.stringify(w1.voice).includes("ひみつ"));
  await p.locator(".lifelog-tally > summary").click();
  const toggle = p.getByLabel("聞き取りの数と、記録庫に渡す週の要点も見せる");
  check("the voice toggle starts on", await toggle.isChecked());
  await toggle.uncheck();
  await p.waitForFunction(async () => (await (await fetch("/api/lifelog/week/settings")).json()).settings?.voiceShare === false, null, { timeout: 5000 }).catch(() => {});
  const w2 = await read();
  check("turned off, the AI gets no voice part", w2.voice === null, JSON.stringify(w2.voice));
  check("turned off, the AI still reads the other counts", Array.isArray(w2.days) && w2.days.length === 7);
  await p.reload();
  await p.getByRole("button", { name: "週の集計" }).click();
  await p.getByLabel("見る週(その日を含む週)").fill("2025-03-05");
  check("the human screen still shows the 聞き取り table", await table.waitFor({ timeout: 10_000 }).then(() => true, () => false));
  await p.locator(".lifelog-tally > summary").click();
  await toggle.check();
  await p.waitForFunction(async () => (await (await fetch("/api/lifelog/week/settings")).json()).settings?.voiceShare === true, null, { timeout: 5000 }).catch(() => {});
  check("turned back on, the AI reads it again", (await read()).voice?.total?.conversations === 2);
  check("no page errors", errors.length === 0, errors.join(" | "));
} finally {
  await browser.close();
}
console.log(fail === 0 ? "ALL PASS" : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
