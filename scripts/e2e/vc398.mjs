import { chromium } from "playwright-core";
// #398: 聞き取り。Omi の webhook で文字起こしを受け、会話ごとに区切る。聞き取りAIが要約を残し、人間は画面で全文と要約を見る。scripts/e2e/run.sh から起動する(VOICE_GAP_SEC=3・VOICE_DRAFT_WAIT_SEC=5)
// #1131 から、1件は1行で、押すと開く。話すそばの文字起こしは下書きで、Omi の会話が届いたら取り込まれる
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const mcp = async (actor, name, args) => {
  const text = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": actor, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  const res = JSON.parse(line.slice(5)).result;
  const body = res.content[0].text;
  return res.isError ? { error: body } : JSON.parse(body);
};

await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));

await p.goto(`${B}/voice`);
await p.locator(".empty", { hasText: "まだ会話がありません" }).waitFor({ timeout: 10_000 });
check("the page opens empty", true);
await p.locator(".voice-settings summary").click();
const url = await p.getByLabel("Omi アプリに貼る送り先").inputValue();
check("the settings show the webhook URL with a key", /\/api\/voice\/omi\?key=[\w-]{30,}$/.test(url), url.replace(/key=.*/, "key=…"));
await p.screenshot({ path: `${SP}/vc398-settings.png` });

// Omi の代わりに送る(Omi は URL に uid を足し、{ segments, session_id } を送る)
const send = (body, key = url) => fetch(`${key}&uid=omi-user`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
check("a wrong key is refused", (await send({ segments: [] }, url.replace(/key=.*/, "key=wrong"))).status === 401);
const r1 = await send({ segments: [{ id: "e2e-1", text: "来週の水曜までに区役所に書類を出す", speaker: "SPEAKER_00", is_user: true, start: 0, end: 3 }], session_id: "omi-user" });
check("the webhook accepts and answers with an empty body", r1.status === 200 && JSON.stringify(await r1.json()) === "{}");
await send({ segments: [{ id: "e2e-2", text: "柿をいただいたので週末にお礼を渡そう", speaker: "SPEAKER_01", is_user: false, start: 3, end: 6 }, { id: "e2e-1", text: "来週の水曜までに区役所に書類を出す", is_user: true, start: 0, end: 3 }] });
await p.reload();
const item = p.locator(".voice-item").first();
await item.waitFor({ timeout: 10_000 });
check("the conversation shows while it goes on", ((await item.textContent()) ?? "").includes("話している途中") && ((await item.textContent()) ?? "").includes("来週の水曜までに区役所"));
await item.locator("button.voice-row").click();
check("a note says what happens next", ((await item.locator(".voice-wait").textContent()) ?? "").includes("Omi の会話に置き換わります"));
await item.getByRole("button", { name: "全文を見る" }).click();
await item.locator(".voice-segments li").nth(1).waitFor({ timeout: 10_000 });
const lines = await item.locator(".voice-segments li").allTextContents();
check("the full text marks me and the other person, without the resent duplicate", lines.length === 2 && lines[0].startsWith("自分") && lines[1].startsWith("相手(1)"), JSON.stringify(lines));

// 黙ると区切れて、聞き取りAIが読める
check("other AIs cannot read the conversations", (await mcp("claude-code:app-dev", "voice_pending", {})).error?.includes("聞き取りAI"));
// 区切れた後、Omi の会話が届かないまま待つ時間(VOICE_DRAFT_WAIT_SEC=5)がたつと、聞き取りAIが下書きを読む
await new Promise((r) => setTimeout(r, 7000));
const pending = await mcp("claude-code:voice", "voice_pending", {});
const conv = pending.conversations?.[0];
check("after the silence the listener AI reads the closed conversation", pending.conversations?.length === 1 && conv.segments.length === 2, JSON.stringify(pending).slice(0, 200));
const countRes = await fetch(`${B}/api/voice/pending`, { headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "e2e:watch" } });
check("the watcher sees the count only", (await countRes.json()).pending === 1);
// 人間に渡すタスクなので、手順も書く(#666。無いと create_task が受け付けない)
const task = await mcp("claude-code:voice", "create_task", { title: "区役所に書類を出す", status: "inbox", dueDate: "2031-03-12", steps: ["区役所の窓口で、書類を出す"] });
// A: 会話に出た日を日付の注記にし、番号を会話に残す
const note = await mcp("claude-code:voice", "add_day_note", { date: "2031-03-12", label: "区役所の締切" });
const done = await mcp("claude-code:voice", "voice_done", {
  id: conv.id,
  title: "区役所の書類と柿のお礼",
  summary: "来週水曜までに区役所へ書類。お隣から柿をもらい、週末にお礼",
  task_ids: [task.task?.id ?? "x"],
  note_ids: [note.day?.id ?? 0],
});
check("the listener AI leaves a summary", done.conversation?.state === "processed", JSON.stringify(done).slice(0, 200));
check("a summary cannot be left twice", (await mcp("claude-code:voice", "voice_done", { id: conv.id, title: "x", summary: "y" })).error?.includes("もう要約"));

// 開いたままの画面が、読み直さなくても要約を出す(#398 の差し戻し: 要約が出ていないと見えた)
await p.locator(".voice-item", { hasText: "区役所の書類と柿のお礼" }).waitFor({ timeout: 25_000 });
const shown = (await p.locator(".voice-item").first().textContent()) ?? "";
check("the open page shows the title and summary without a reload", !shown.includes("要約待ち") && shown.includes("週末にお礼"), shown);
// 付いたタスクは件数でなく番号で出し、押すとそのタスクを開く(#474: 2つの会話に同じタスクが付くと、件数の合計が多く見えた)
const ref = p.locator(".voice-item").first().locator(".voice-task-refs a");
check(
  "the page lists the task by its number with a link",
  (await ref.count()) === 1 && (await ref.textContent()) === `#${task.task?.seq}` && (await ref.getAttribute("href")) === `/tasks/${task.task?.id}` && !shown.includes("起票したタスク"),
  shown
);
check("the page counts the day notes the listener AI added", shown.includes("日付の注記 1件"), shown);
check("the waiting note goes away once summarized", (await p.locator(".voice-item .voice-wait").count()) === 0);

// #813: Omi が会話の終わりに送る要約も、同じ送り先で受ける。Omi の要約を先に出し、聞き取りAIの要約はたたむ
const memRes = await send({
  id: "e2e-omi-1",
  created_at: conv.lastAt,
  started_at: conv.startedAt,
  finished_at: conv.lastAt,
  transcript_segments: [
    { text: "来週の水曜までに区役所に書類を出す", speaker: "SPEAKER_00", speakerId: 0, is_user: true, start: 0, end: 3 },
    { text: "柿をいただいたので週末にお礼を渡そう", speaker: "SPEAKER_01", speakerId: 1, is_user: false, start: 3, end: 6 },
  ],
  structured: {
    title: "区役所と柿のお礼",
    overview: "**区役所**に書類を出す話と、柿のお礼の話",
    emoji: "🏛",
    category: "family",
    action_items: [{ description: "区役所に書類を出す", completed: false }],
    events: [{ title: "区役所の締切", start: "2031-03-12T00:00:00Z", duration: 30, description: "窓口は17時まで" }],
  },
  apps_response: [],
  discarded: false,
});
check("the webhook takes Omi's conversation on the same URL with an empty answer", memRes.status === 200 && JSON.stringify(await memRes.json()) === "{}");
// 全文の無い会話(要約だけが届いた物。#1131 から「全文なし」の1件)
const daysAgo = (d, min = 0) => new Date(Date.now() - d * 86_400_000 + min * 60_000).toISOString();
await send({ id: "e2e-omi-only", started_at: daysAgo(3), finished_at: daysAgo(3, 20), structured: { title: "要約だけの会話", overview: "全文の無い会話" }, discarded: false });
await p.reload();
const withOmi = p.locator(".voice-item", { hasText: "区役所と柿のお礼" });
await withOmi.waitFor({ timeout: 10_000 });
check("the draft was taken into Omi's conversation (one row, not two)", (await p.locator(".voice-item", { hasText: "区役所" }).count()) === 1);
await withOmi.locator("button.voice-row").click();
await withOmi.locator(".voice-omi").waitFor({ timeout: 10_000 });
check("the conversation shows Omi's title with its emoji", ((await withOmi.locator(".voice-title").textContent()) ?? "") === "🏛 区役所と柿のお礼");
check("Omi's overview reads Markdown", (await withOmi.locator(".voice-omi strong", { hasText: "区役所" }).count()) === 1);
check("Omi's action items and events show", ((await withOmi.locator(".voice-omi-items").textContent()) ?? "").includes("区役所に書類を出す") && ((await withOmi.locator(".voice-omi-events").textContent()) ?? "").includes("窓口は17時まで"));
const aiSummary = withOmi.locator("details.voice-ai-summary");
check("the listener AI's summary (carried over from the draft) folds under Omi's", (await aiSummary.count()) === 1 && !(await aiSummary.evaluate((d) => d.open)) && ((await aiSummary.locator("summary").textContent()) ?? "").includes("区役所の書類と柿のお礼"));
check("the task links carried over from the draft", ((await withOmi.locator(".voice-task-refs a").textContent()) ?? "") === `#${task.task?.seq}`);
await aiSummary.locator("summary").click();
check("the folded summary opens", await aiSummary.locator(".voice-summary", { hasText: "週末にお礼" }).isVisible());
const only = p.locator(".voice-item.stage-noText");
check(
  "a conversation without the full text is one row on its own day, below the newer one",
  (await only.count()) === 1 && ((await only.locator(".voice-state").textContent()) ?? "") === "全文なし" && (await p.locator(".voice-item").last().evaluate((el) => el.classList.contains("stage-noText")))
);
await only.locator("button.voice-row").click();
check("it says the full text is not here yet", ((await only.locator(".voice-wait").textContent()) ?? "").includes("全文がまだありません"));
await p.screenshot({ path: `${SP}/vc398-omi.png`, fullPage: true });
p.once("dialog", (d) => d.accept());
await only.getByRole("button", { name: "消す" }).click();
await only.waitFor({ state: "detached", timeout: 10_000 });
check("the summary-only conversation can be deleted", (await p.locator(".voice-item.stage-noText").count()) === 0);

// D: 言葉で探す。全文に当たった所に印が付く
await p.getByLabel("会話を探す").fill("柿 お礼");
await p.getByRole("button", { name: "言葉で探す", exact: true }).click();
await p.locator(".voice-search-note", { hasText: "「柿 お礼」の会話 1件" }).waitFor({ timeout: 10_000 });
await p.locator(".voice-hits mark").first().waitFor({ timeout: 10_000 }).catch(() => {});
check("search marks the hit in the full text", (await p.locator(".voice-hits mark").count()) > 0 && ((await p.locator(".voice-hits").textContent()) ?? "").includes("柿をいただいた"));
await p.getByLabel("会話を探す").fill("北海道");
await p.getByRole("button", { name: "言葉で探す", exact: true }).click();
await p.locator(".empty", { hasText: "当てはまる会話がありません" }).waitFor({ timeout: 10_000 });
check("a word in no conversation finds nothing", (await p.locator(".voice-item").count()) === 0);
await p.getByRole("button", { name: "探すのをやめる" }).click();
await p.locator(".voice-item").first().waitFor({ timeout: 10_000 });

// F: 残す印。残した会話だけに絞れる
const first = p.locator(".voice-item").first();
if ((await first.locator(".voice-body").count()) === 0) await first.locator("button.voice-row").click();
await first.getByRole("button", { name: "残す", exact: true }).click();
await p.locator(".voice-item .voice-kept").waitFor({ timeout: 10_000 });
await p.getByLabel("残した会話だけ").check();
await p.locator(".voice-item .voice-kept").waitFor({ timeout: 10_000 });
check("the kept-only filter shows the kept conversation", (await p.locator(".voice-item").count()) === 1);
await p.getByLabel("残した会話だけ").uncheck();

// E: 聞き取りAIが書いたまとめが、画面の上に出る
const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
const digest = await mcp("claude-code:voice", "voice_add_digest", { kind: "day", period_start: today, text: "区役所の書類と、柿のお礼の話をした\n(タスク無し)の行は無し" });
check("the listener AI leaves a day digest", digest.digest?.kind === "day", JSON.stringify(digest).slice(0, 200));
check("other AIs cannot write a digest", (await mcp("claude-code:app-dev", "voice_add_digest", { kind: "day", period_start: today, text: "x" })).error?.includes("聞き取りAI"));
await p.goto(`${B}/voice#voice-${conv.id}`);
await p.reload();
const dayDigest = p.locator(".voice-day .voice-digest.day", { hasText: "柿のお礼の話をした" });
await dayDigest.waitFor({ timeout: 10_000 });
check("the day digest folds under the day's heading", ((await dayDigest.locator("summary").textContent()) ?? "") === "1日のまとめ" && !(await dayDigest.evaluate((d) => d.open)));
// 前に配ったリンクは下書きの番号。下書きは Omi の会話に取り込んだので、取り込んだ先が開く
const opened = p.locator("li.voice-item.open");
await opened.waitFor({ timeout: 10_000 }).catch(() => {});
check("an old link to the draft opens the Omi conversation", ((await opened.textContent()) ?? "").includes("区役所と柿のお礼"));
await p.screenshot({ path: `${SP}/vc398-list.png`, fullPage: true });

// 消す
p.once("dialog", (d) => d.accept());
await p.locator("li.voice-item.open").getByRole("button", { name: "消す" }).click();
await p.locator(".empty", { hasText: "まだ会話がありません" }).waitFor({ timeout: 10_000 });
check("deleting removes the conversation", (await p.locator(".voice-item").count()) === 0);
const aiList = await ctx.request.fetch(`${B}/api/voice`, { headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "claude-code:voice" } });
check("the page API refuses AI keys", aiList.status() === 403);
check("no horizontal overflow", (await p.evaluate(() => document.documentElement.scrollWidth)) <= 390);
check("no page errors", errors.length === 0, errors.join(" | "));

await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
