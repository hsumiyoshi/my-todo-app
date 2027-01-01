import { chromium } from "playwright-core";
import { createRequire } from "node:module";
// #1831: 「最後に動いた」を、一覧の行・ホーム・詳細に出す。裏の処理と印の付け外しでは新しくしない。動いた順に並べられる。
// 題名と名前は作り物。scripts/e2e/run.sh から起動する
const require = createRequire(import.meta.url);
const Database = require("better-sqlite3");
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const SP = new URL("./out", import.meta.url).pathname;
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const db = new Database(process.env.E2E_DB);
const login = await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const AI = "claude-code:mv1831";
const req = async (method, path, body, ai) => {
  const headers = ai ? { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": ai } : { Cookie: COOKIE, "content-type": "application/json" };
  return (await fetch(B + path, { method, headers, body: body ? JSON.stringify(body) : undefined })).json();
};
const mk = async (title, extra = {}) => (await req("POST", "/api/tasks", { title: `MV ${title}`, status: "todo", ...extra })).task;
const task = async (id) => (await req("GET", `/api/tasks/${id}`)).task;
const HOUR = 3600_000;
/** 前に動いた事にする */
const moved = (id, hoursAgo, by, what) => {
  const at = new Date(Date.now() - hoursAgo * HOUR).toISOString();
  db.prepare("UPDATE tasks SET moved_at = ?, moved_by = ?, moved_what = ? WHERE id = ?").run(at, by, what, id);
  return at;
};
const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });

// --- 決まり: 数える物と、数えない物 ---
const talk = await mk("本棚の寸法を測る");
const old = moved(talk.id, 200, "human", "説明");
await req("PATCH", `/api/tasks/${talk.id}`, { pinned: true });
await req("PATCH", `/api/tasks/${talk.id}`, { today: true });
await req("PATCH", `/api/tasks/${talk.id}`, { today: false });
await req("PATCH", `/api/tasks/${talk.id}`, { pinned: false });
await req("POST", `/api/tasks/${talk.id}/comments`, { text: "📝 このまま", kind: "note" });
check("1. 印の付け外しと、ボタンの覚えでは、新しくしない", (await task(talk.id)).movedAt === old);
await req("POST", `/api/tasks/${talk.id}/comments`, { text: "幅は 80cm でした" }, AI);
let now = await task(talk.id);
check("1. AI のコメントで新しくなる", now.movedAt > old && now.movedBy === `ai:${AI}` && now.movedWhat === "コメント", JSON.stringify([now.movedAt, now.movedBy, now.movedWhat]));

// --- 見た目に使う物 ---
moved(talk.id, 0.2, `ai:${AI}`, "コメント");
const plan = await mk("棚板を注文する", { dueDate: today, project: "本棚", tags: ["買い物"], priority: 1 });
moved(plan.id, 30, "human", "締切");
const stale = await mk("古い棚の引き取り先を探して、見積りを3社から集めて、いちばん安い所に頼む", { scheduledDate: today });
moved(stale.id, 24 * 12, "human", "予定");
const long = await mk("壁の色を決める", { assigneeType: "ai" });
moved(long.id, 5, "ai:claude-code:a-very-long-session-name-for-test", "報告");
const child = await mk("ねじを数える", { parentId: talk.id });
moved(child.id, 48, "human", "状態");

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const errors = [];
try {
  const enter = async (opts) => {
    const ctx = await browser.newContext({ timezoneId: "Asia/Tokyo", ...opts });
    await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(String(e)));
    return page;
  };
  const rowOf = (page, title) => page.locator(".row", { has: page.locator(".row-title", { hasText: new RegExp(`^MV ${title}`) }) });
  /** 行の形: 時刻が題名より下か右に収まり、画面の外に出ない */
  const shape = (page) =>
    page.evaluate(() => {
      const rows = [...document.querySelectorAll(".row")].filter((r) => r.querySelector(".row-title")?.textContent.startsWith("MV "));
      return {
        over: document.documentElement.scrollWidth - window.innerWidth,
        bad: rows.flatMap((r) => {
          const t = r.querySelector(".row-title").getBoundingClientRect();
          const m = r.querySelector(".moved-at").getBoundingClientRect();
          const box = r.getBoundingClientRect();
          const apart = m.top >= t.bottom - 1 || m.left >= t.right - 1;
          return apart && m.right <= box.right && m.bottom <= box.bottom + 1 ? [] : [r.querySelector(".row-title").textContent.slice(0, 12)];
        }),
        titles: rows.map((r) => Math.round(r.querySelector(".row-title").getBoundingClientRect().width)),
      };
    });

  // --- スマホの一覧 ---
  const p = await enter({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  await p.goto(`${B}/tasks`);
  await rowOf(p, "本棚の寸法").locator(".moved-at").waitFor();
  const label = async (page, title) => (await rowOf(page, title).locator(".moved-at").innerText()).replace(/\s/g, "");
  check("2. スマホ: 「何分前・だれ」を出す", /^1[2-3]分前・/.test(await label(p, "本棚の寸法")), await label(p, "本棚の寸法"));
  check("2. スマホ: 1日より前は日付で出す", /^(\d{4}\/)?\d\d\/\d\d・自分$/.test(await label(p, "棚板を注文")), await label(p, "棚板を注文"));
  const s1 = await shape(p);
  // 時刻を消した時と比べて、題名の幅が変わらない。1件の高さは、旗だけの行が無くなった分、前より低い
  const plain = await p.evaluate(() => {
    const css = document.createElement("style");
    css.textContent = ".moved-at { display: none !important }";
    document.head.append(css);
    const w = [...document.querySelectorAll(".row")].filter((r) => r.querySelector(".row-title")?.textContent.startsWith("MV ")).map((r) => Math.round(r.querySelector(".row-title").getBoundingClientRect().width));
    css.remove();
    return w;
  });
  check("2. スマホ: 題名の幅を削らず、行に収まる", s1.over <= 0 && !s1.bad.length && JSON.stringify(s1.titles) === JSON.stringify(plain), JSON.stringify([s1, plain]));
  const flag = await rowOf(p, "棚板を注文").evaluate((r) => {
    const f = r.querySelector(".today-flag").getBoundingClientRect();
    const m = r.querySelector(".row-meta").getBoundingClientRect();
    return { apart: f.right <= m.left + 1, same: f.top < m.bottom && m.top < f.bottom, tall: Math.round(r.getBoundingClientRect().height) };
  });
  check("2. スマホ: 旗を、札と時刻の行の左に置く", flag.apart && flag.same && flag.tall < 100, JSON.stringify(flag));
  const order = p.locator(".task-order");
  await order.getByText("動いた順").click();
  await p.locator('.list-section[data-section="moved-old"]').waitFor();
  const heads = await p.evaluate(() =>
    [...document.querySelectorAll(".list-section")].flatMap((s) => [...s.querySelectorAll(".row-title")].filter((t) => t.textContent.startsWith("MV ")).map((t) => [s.dataset.section, t.childNodes[0].textContent.slice(3, 9)]))
  );
  const group = (t) => heads.find((h) => t.startsWith(h[1]))?.[0];
  check("3. 動いた順: 最近動いた物と、長く動いていない物に分かれる", group("古い棚の引き取り先") === "moved-old" && ["moved-1", "moved-7"].includes(group("棚板を注文する")) && ["moved-0", "moved-1"].includes(group("本棚の寸法を測る")), JSON.stringify(heads));
  const box = await order.evaluate((el) => ({ right: el.getBoundingClientRect().right, tall: Math.round(el.getBoundingClientRect().height) }));
  check("3. 並びの切り替えが、画面に収まる", box.right <= 390 && box.tall < 50, JSON.stringify(box));
  await p.screenshot({ path: `${SP}/mv1831-phone.png` });
  await p.setViewportSize({ width: 320, height: 640 });
  const s2 = await shape(p);
  const narrow = await order.evaluate((el) => el.getBoundingClientRect().right);
  check("3. 幅320px でも収まる", s2.over <= 0 && !s2.bad.length && narrow <= 320, JSON.stringify([s2, narrow]));
  await p.setViewportSize({ width: 390, height: 844 });

  // --- 詳細 ---
  await rowOf(p, "本棚の寸法").locator(".row-title").click();
  const line = p.locator(".modal-panel .moved-line");
  await line.waitFor();
  check("4. 詳細: 正確な日時・だれが・何を", /^最後に動いた: 1[2-3]分前 · (\d\d\/\d\d )?\d{1,2}:\d\d・.+\(コメント\)$/.test(await line.innerText()), await line.innerText());
  check("4. サブタスクの行にも出る", /^(\d{4}\/)?\d\d\/\d\d・自分$/.test((await p.locator(".modal-panel .subtask-row .moved-at").innerText()).replace(/\s/g, "")));
  const times = await p.locator(".modal-panel .comment-card .comment-time").allInnerTexts();
  check("4. コメントに、書いた時刻が文字で出る", times.length >= 1 && times.every((t) => /\d{1,2}:\d\d$/.test(t)), JSON.stringify(times));
  await p.screenshot({ path: `${SP}/mv1831-detail.png` });
  const field = p.locator(".modal-panel .comment-box textarea").first();
  await field.fill("測り直します");
  await p.locator(".modal-panel .comment-box").getByRole("button", { name: "送る", exact: true }).click();
  await p.waitForFunction(() => /たった今.*自分/.test(document.querySelector(".modal-panel .moved-line")?.textContent ?? ""), null, { timeout: 15000 });
  check("4. コメントを書くと、その場で新しくなる", true);

  // --- ホームと PC ---
  await p.goto(`${B}/`);
  await rowOf(p, "棚板を注文").first().locator(".moved-at").waitFor();
  check("5. ホームの行にも出る", /・自分$/.test((await rowOf(p, "棚板を注文").first().locator(".moved-at").innerText()).replace(/\s/g, "")));
  await p.screenshot({ path: `${SP}/mv1831-home.png`, fullPage: true });
  const q = await enter({ viewport: { width: 1280, height: 900 } });
  await q.goto(`${B}/tasks`);
  await rowOf(q, "棚板を注文").locator(".moved-at").waitFor();
  const s3 = await shape(q);
  check("6. PC: 行の右に収まる", s3.over <= 0 && !s3.bad.length, JSON.stringify(s3));
  const cut = await rowOf(q, "壁の色").locator(".moved-at").evaluate((el) => el.getBoundingClientRect().width);
  check("6. 長い名前は、名前だけを切る", cut <= 171 && (await label(q, "壁の色")).startsWith("5時間前"), String(cut));
  await q.locator(".task-order").getByText("動いた順").click();
  await q.locator('.list-section[data-section="moved-old"]').waitFor();
  await q.screenshot({ path: `${SP}/mv1831-pc.png` });
  check("画面のエラーが無い", errors.length === 0, errors.join(" / ").slice(0, 300));
} catch (e) {
  fail++;
  console.log("FAIL 途中で止まった", String(e).slice(0, 600));
} finally {
  await browser.close();
}
console.log(fail ? `NG ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
