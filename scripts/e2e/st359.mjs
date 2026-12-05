import { chromium } from "playwright-core";
// #359: 今日の始め(締切超過・今日の候補・Inbox をその場で片付ける)。scripts/e2e/run.sh から起動する
// #730 で、ホームのカードと上の1行は「今日の3つ」に置き換えた。今日の始めへは、今日の3つのカードの下から行く
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };

const login = await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const req = (m, path, body) => fetch(`${B}${path}`, { method: m, headers: { Cookie: COOKIE, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
const day = (n) => new Date(Date.now() + n * 86_400_000).toLocaleDateString("sv-SE");
const today = day(0);

// 手順に載る物だけにする: 開いているタスクを片付けてから、締切超過1件・候補1件・Inbox 1件を入れる
const open = (await (await req("GET", "/api/tasks?status=inbox,backlog,todo,doing,waiting,waiting_ext")).json()).tasks ?? [];
for (const t of open) await req("PATCH", `/api/tasks/${t.id}`, { status: "archived" });
const overdue = (await (await req("POST", "/api/tasks", { title: "ST359 過ぎた締切", status: "todo", dueDate: day(-2) })).json()).task;
const pick = (await (await req("POST", "/api/tasks", { title: "ST359 明日が締切", status: "todo", dueDate: day(1) })).json()).task;
await req("POST", "/api/tasks", { title: "ST359 未整理", status: "inbox" });
await req("POST", "/api/tasks", { title: "ST359 AIの", status: "todo", dueDate: day(1), assigneeType: "ai" });

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
// 今日の3つは、夜(22時〜翌4時)に「今日をしめる」へ変わる(画面の時計で決める。lib/todayThree.ts の dayOf)。
// 夜に流すと朝の札が無く落ちていたので、画面の時計を今日の昼(UTC 10時 = 日本 19時)に留める
await p.clock.setFixedTime(new Date(`${today}T10:00:00Z`));
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));

// アプリはホームでなく前の画面(Todo など)で開くことが多い。その画面の上にも、今日の3つを1行で出す(#730)
await p.goto(`${B}/todo`);
const banner = p.locator(".three-banner");
await banner.waitFor({ timeout: 10_000 }).catch(() => {});
const btext = (await banner.textContent().catch(() => "")) ?? "";
check("the Todo list shows today's three in one line", btext.includes("今日の3つ") && btext.includes("まだ決めていません"), btext);
check("the one-line banner links home to decide", (await banner.getByRole("link", { name: "決める" }).getAttribute("href")) === "/");
// スマホのメニューからも開ける
await p.locator(".status-fab").tap();
await p.waitForTimeout(300);
check("the phone menu has the start", (await p.locator(".sheet-item", { hasText: "今日の始め" }).getAttribute("href")) === "/start");
await p.locator(".sheet-overlay").click({ position: { x: 10, y: 10 } });
// 判断の画面には出さない
await p.goto(`${B}/weekly`);
await p.waitForTimeout(1500);
check("no one-line banner on the weekly review", (await p.locator(".three-banner").count()) === 0);

await p.goto(`${B}/`);
const card = p.locator(".today-three");
await card.waitFor({ timeout: 10_000 }).catch(() => {});
check("home shows today's three instead of the old start card", (await p.locator(".start-card").count()) === 0 && (await card.count()) === 1);
check("home has no one-line banner (the card is there)", (await p.locator(".three-banner").count()) === 0);
await card.getByRole("link", { name: "書き出す・仕分ける(今日の始め)" }).click();
await p.waitForURL(/\/start/);
// 書き出す・見渡すは毎回通る(#380)。ここでは書き出さずに進む
await p.getByRole("button", { name: "今は無いので次へ" }).click();
await p.getByRole("button", { name: "見渡したので次へ" }).click();

// 手順1: 締切超過を「今日やる」。過ぎた締切も今日に揃い、記録が残る
await p.locator(".weekly-title", { hasText: "ST359 過ぎた締切" }).waitFor({ timeout: 10_000 });
await p.waitForTimeout(600);
await p.locator(".weekly-actions .btn", { hasText: "今日やる" }).click();
await p.waitForTimeout(1200);
const o = (await (await req("GET", `/api/tasks/${overdue.id}`)).json()).task;
check("the overdue task moves to today with its due date", o.scheduledDate === today && o.dueDate === today, `${o.scheduledDate} ${o.dueDate}`);
const nextStep = p.getByRole("button", { name: "次の手順へ" });
if (await nextStep.isVisible().catch(() => false)) await nextStep.click();

// 手順2: 候補を「今日やる」。AI担当は候補に出ない
await p.locator(".weekly-title", { hasText: "ST359 明日が締切" }).waitFor({ timeout: 10_000 });
const reasons = (await p.locator(".start-reasons").textContent()) ?? "";
check("the pick shows why it was picked", reasons.includes("締切"), reasons);
check("the AI task is not a pick", !reasons.includes("AIの") && (await p.locator(".weekly-count").textContent())?.trim() === "1 / 1");
await p.waitForTimeout(600);
await p.locator(".weekly-actions .btn", { hasText: "今日やる" }).click();
await p.waitForTimeout(1200);
const k = (await (await req("GET", `/api/tasks/${pick.id}`)).json()).task;
check("the pick is set for today", k.scheduledDate === today && k.dueDate === day(1), `${k.scheduledDate} ${k.dueDate}`);
if (await nextStep.isVisible().catch(() => false)) await nextStep.click();

// 手順3: Inbox は後回しにできる
await p.getByRole("button", { name: "後回しにして次へ" }).click();
await p.locator(".start-done", { hasText: "今日やる物は" }).filter({ hasNotText: "数えています" }).waitFor({ timeout: 10_000 }).catch(() => {});
const done = (await p.locator(".start-done").textContent()) ?? "";
check("the last step counts today's tasks", done.includes("今日やる物は 2件"), done);
check("the last step leads to the timeline", (await p.getByRole("link", { name: "空いた時間に置く" }).getAttribute("href")) === "/timeline?mode=day");

// 今日の始めを済ませても、ホームの今日の3つは出たまま(今日の始めは、やりたい時だけ使う)
await p.getByRole("button", { name: "ホームへ" }).click();
await p.waitForURL((u) => u.pathname === "/");
await p.locator(".today-three").waitFor({ timeout: 10_000 }).catch(() => {});
check("today's three stays after finishing the start flow", (await p.locator(".today-three").count()) === 1);

// 1行の「後で」は隠したままにする(読み込み直しても出ない)
await p.goto(`${B}/todo`);
await p.locator(".three-banner").waitFor({ timeout: 10_000 }).catch(() => {});
await p.locator(".three-banner-later").click();
check("later hides the one-line banner", (await p.locator(".three-banner").count()) === 0);
await p.reload();
await p.waitForTimeout(1500);
check("later keeps it hidden after a reload", (await p.locator(".three-banner").count()) === 0);

// 書き出す・見渡すは毎回通り、片付ける物の無い手順は飛ばす: 締切超過と候補はもう今日に決めたので、見渡した後は Inbox の手順へ
await p.goto(`${B}/start`);
await p.locator(".start-dump").waitFor({ timeout: 10_000 }).catch(() => {});
check("the flow starts with writing things down", ((await p.locator(".weekly-steps li.current").textContent()) ?? "").includes("頭の中を書き出す"), await p.locator(".weekly-steps li.current").textContent());
await p.getByRole("button", { name: "今は無いので次へ" }).click();
await p.getByRole("button", { name: "見渡したので次へ" }).click();
await p.locator(".weekly-steps li.current", { hasText: "Inbox" }).waitFor({ timeout: 10_000 }).catch(() => {});
check("after looking over, the flow skips to the first step with work", ((await p.locator(".weekly-steps li.current").textContent()) ?? "").includes("Inbox"), await p.locator(".weekly-steps li.current").textContent());
check("the step is kept in the address", p.url().endsWith("/start?step=5"), p.url());
check("no page errors", errors.length === 0, errors.join(" | "));

await browser.close();
console.log(fail ? `${fail} FAILED` : "ALL PASS");
process.exit(fail ? 1 : 0);
