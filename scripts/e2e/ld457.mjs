import { chromium } from "playwright-core";
// #457: 画面が15秒ごとに送る取得を減らした。実際に出た要求を数えて確かめる。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
let fail = 0;
const check = (n, ok, info = "") => {
  if (!ok) fail++;
  console.log(ok ? "PASS" : "FAIL", n, info);
};
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const errors = [];
const watch = (p) => {
  const urls = [];
  p.on("request", (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith("/api/")) urls.push(u.pathname + u.search);
  });
  p.on("pageerror", (e) => errors.push(String(e)));
  return urls;
};
const POLL = 16_000;

// スマホ: 隠れたサイドバーは件数・タグを取りに行かない。メニューとホライズンは滞留を数えさせない。ベルは新しい行だけ取る
const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, timezoneId: "Asia/Tokyo" });
await phone.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await phone.newPage();
const pu = watch(p);
await p.goto(`${B}/`);
await p.waitForTimeout(POLL + 1500);
const counts = pu.filter((u) => u.startsWith("/api/counts"));
check("phone: counts are fetched", counts.length >= 2, JSON.stringify(counts));
check(
  "phone: every counts call skips the stale count",
  counts.every((u) => u.includes("stale=0")),
  JSON.stringify(counts),
);
check(
  "phone: the hidden sidebar does not fetch tags",
  !pu.some((u) => u.startsWith("/api/tags")),
  JSON.stringify(pu.filter((u) => u.startsWith("/api/tags"))),
);
const acts = pu.filter((u) => u.startsWith("/api/activity"));
check(
  "phone: the bell loads 100 rows once, then asks only for newer rows",
  acts.length >= 2 && !acts[0].includes("after=") && acts.slice(1).every((u) => u.includes("after=")),
  JSON.stringify(acts),
);

// パソコン: 一覧から抜けて終わった行は1回だけ読み直す。置き場を変えただけの行(画面に残る)は今までどおり読み直す
const desk = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Tokyo" });
await desk.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const api = async (method, path, data) =>
  (
    await desk.request.fetch(`${B}${path}`, { method, data, headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "e2e:seed" } })
  ).json();
const done = (await api("POST", "/api/tasks", { title: "LD457 終える物", status: "todo", assigneeType: "human" })).task;
const moved = (await api("POST", "/api/tasks", { title: "LD457 Backlog へ動かす物", status: "todo", assigneeType: "human" })).task;
const q = await desk.newPage();
const qu = watch(q);
await q.goto(`${B}/todo`);
await q.locator(".row", { hasText: "LD457 終える物" }).first().waitFor({ timeout: 10_000 });
await q.locator(".row", { hasText: "LD457 Backlog へ動かす物" }).first().waitFor({ timeout: 10_000 });
// 別の端末で動かしたことにする(この画面の再読み込みの合図は出さない)
const patch = (id, body) =>
  q.evaluate(
    async ([id, body]) =>
      (await fetch(`/api/tasks/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }))
        .status,
    [id, body],
  );
check(
  "the human finishes one task and moves the other",
  (await patch(done.id, { status: "done" })) === 200 && (await patch(moved.id, { status: "backlog" })) === 200,
);
qu.length = 0;
await q.waitForTimeout(2 * POLL + 1500);
const reads = (id) => qu.filter((u) => u === `/api/tasks/${id}`).length;
check("a finished row that left the list is read again only once", reads(done.id) === 1, `reads=${reads(done.id)}`);
check("a moved row that stays on screen is still read on each poll", reads(moved.id) >= 2, `reads=${reads(moved.id)}`);
check("the moved row stays where it was (#203)", (await q.locator(".row", { hasText: "LD457 Backlog へ動かす物" }).count()) === 1);
check("the finished row is not shown", (await q.locator(".row", { hasText: "LD457 終える物" }).count()) === 0);
check(
  "desktop: no screen asks for the stale count (#1781)",
  qu.some((u) => u.startsWith("/api/counts")) && qu.filter((u) => u.startsWith("/api/counts")).every((u) => u.includes("stale=0")),
  JSON.stringify(qu.filter((u) => u.startsWith("/api/counts"))),
);
// 完了の一覧は、新しく閉じた順に20件。「もっと見る」で20件ずつ増やす
const closed = [];
for (let i = 0; i < 24; i++)
  closed.push((await api("POST", "/api/tasks", { title: `LD457 閉じた物 ${i}`, status: "todo", assigneeType: "human" })).task);
for (const t of closed) await patch(t.id, { status: "done" });
const lastClosed = closed[0];
await new Promise((r) => setTimeout(r, 20));
await patch(lastClosed.id, { status: "todo" });
await patch(lastClosed.id, { status: "done" });
qu.length = 0;
await q.goto(`${B}/done`);
await q.locator(".row", { hasText: "LD457 閉じた物" }).first().waitFor({ timeout: 10_000 });
const doneRows = q.locator(".task-group .row-wrap");
check("the done list shows 20 rows", (await doneRows.count()) === 20, String(await doneRows.count()));
check(
  "the done list asks the server for 21 rows, not all",
  qu.some((u) => u.startsWith("/api/tasks?") && u.includes("status=done") && u.includes("limit=21")),
  JSON.stringify(qu.filter((u) => u.startsWith("/api/tasks?"))),
);
check(
  "the last closed task comes first",
  (await doneRows.first().textContent()).includes("LD457 閉じた物 0"),
  await doneRows.first().textContent(),
);
const more = q.getByRole("button", { name: /もっと見る/ });
check("a more button is shown", (await more.count()) === 1);
await more.click();
await q.waitForFunction(() => document.querySelectorAll(".task-group .row-wrap").length > 20, null, { timeout: 10_000 });
const after = await doneRows.count();
check("more shows up to 20 more", after > 20 && after <= 40, String(after));

check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
