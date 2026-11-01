import { chromium } from "playwright-core";
// 28回目のレビューの高の指摘(画面)を固定する。scripts/e2e/run.sh から起動する
// - 今日の始め・週次のカードで作業中を先の日へ動かすと、知らせて「取り消す」で作業中にも戻す
// - AIが作業中の物は、カードでも押す前に確かめる(断れば動かさない)
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));

const login = await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const AI = { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "claude-code:r28" };
const req = (m, path, body, ai) =>
  fetch(`${B}${path}`, { method: m, headers: { ...(ai ? AI : { Cookie: COOKIE }), "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
const get = async (id) => (await (await req("GET", `/api/tasks/${id}`)).json()).task;
const today = new Date().toLocaleDateString("sv-SE");

// 人間の作業中(締切は今日)と、AIが手伝っている人間担当の作業中(締切は今日)
const mine = (await (await req("POST", "/api/tasks", { title: "R28 人の作業中", status: "doing", dueDate: today, priority: 0 })).json()).task;
const helped = (await (await req("POST", "/api/tasks", { title: "R28 AIが手伝う作業中", status: "todo", dueDate: today, priority: 0 })).json()).task;
await req("POST", `/api/tasks/${helped.id}/claim`, {}, true);
await req("PATCH", `/api/tasks/${helped.id}`, { status: "doing" }, true);
const held = await get(helped.id);
check("setup: the AI holds the human's task in progress", held.status === "doing" && held.claimedBy === "ai:claude-code:r28", JSON.stringify([held.status, held.claimedBy]));

// 今日やる物を選ぶ手順で、目当てのカードまで「今日はやらない」で送る
const card = p.locator(".weekly-card").first();
const showCard = async (title) => {
  for (let i = 0; i < 20; i++) {
    await p.waitForTimeout(800);
    if (((await card.textContent()) ?? "").includes(title)) return true;
    const skip = p.getByRole("button", { name: "今日はやらない" });
    if ((await skip.count()) === 0) return false;
    await skip.click();
  }
  return false;
};

await p.goto(`${B}/start?step=4`);
await p.locator(".weekly-steps li.current", { hasText: "今日やる物を選ぶ" }).waitFor({ timeout: 10_000 }).catch(() => {});
check("the picks step is open", ((await p.locator(".weekly-steps li.current").textContent()) ?? "").includes("今日やる物を選ぶ"), await p.locator(".weekly-steps li.current").textContent());

// 人間の作業中: 明日へ動かすと知らせ、取り消すと作業中にも戻る
check("the human's task in progress is a pick", await showCard("R28 人の作業中"));
await p.waitForTimeout(800);
await p.getByRole("button", { name: "明日やる" }).click();
const toast = p.locator(".app-toast", { hasText: `#${mine.seq} の` });
await toast.waitFor({ timeout: 10_000 }).catch(() => {});
const toastText = (await toast.textContent()) ?? "";
check("moving it says the task in progress went back to Todo", toastText.includes("作業中を解いて Todo にしました"), toastText);
const moved = await get(mine.id);
check("the ledger moved it and released the work in progress", moved.status === "todo" && moved.scheduledDate > today, JSON.stringify([moved.status, moved.scheduledDate]));
await toast.locator(".ghost-btn", { hasText: "取り消す" }).click();
await p.waitForTimeout(2500);
const back = await get(mine.id);
check("undo puts it back in progress with no do date", back.status === "doing" && !back.scheduledDate, JSON.stringify([back.status, back.scheduledDate]));

// AIが手伝っている作業中: 押す前に確かめ、断れば何も送らない
let asked = "";
p.once("dialog", (d) => { asked = d.message(); void d.dismiss(); });
check("the task the AI works on is a pick", await showCard("R28 AIが手伝う作業中"));
await p.waitForTimeout(800);
await p.getByRole("button", { name: "明日やる" }).click();
await p.waitForTimeout(1500);
check("moving the AI's work in progress asks first", asked.includes("AIが作業中"), asked);
const kept = await get(helped.id);
check("declining leaves it in progress with the AI's claim", kept.status === "doing" && kept.claimedBy === "ai:claude-code:r28" && !kept.scheduledDate, JSON.stringify([kept.status, kept.claimedBy, kept.scheduledDate]));
check("declining says nothing was moved", ((await p.locator(".weekly-notice, .notice, [role=status]").allTextContents()).join(" ") + ((await p.content()) ?? "")).includes("動かしませんでした"));
check("no page errors", errors.length === 0, errors.join(" | "));

await browser.close();
console.log(fail ? `${fail} FAILED` : "ALL PASS");
process.exit(fail ? 1 : 0);
