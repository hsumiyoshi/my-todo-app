import { chromium } from "playwright-core";
// #1744: 頭の地図。テーマの下に計画を縦に並べ、畳んだ行だけで「次に決まれば進む事」まで読める。
// 確かめる事:
// - 畳んだ行に、誰の番か・今の詰まり・次に決まれば進む事が出る。上に、あなたが決めると進む計画の数
// - 押すと、3行・残りのタスク・分かれた話と合流した話が開く。タスクを押すと、そのタスクが開く
// - 決まった事の後にあなたが書くと、「古いかもしれない」が出る
// - スマホの幅(320・390)と暗い画面で、横にはみ出さない。押す所は高さ44px以上
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => {
  if (!ok) fail++;
  console.log(ok ? "PASS" : "FAIL", n, ok ? "" : info);
};
const errors = [];
const ME = "claude-code:app-dev";
const login = await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
const human = async (method, path, data) => {
  const r = await fetch(`${B}${path}`, { method, headers: { Cookie: cookie, "content-type": "application/json" }, body: data ? JSON.stringify(data) : undefined });
  return await r.json().catch(() => ({}));
};
const mcp = async (name, args) => {
  const text = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": ME, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  const res = JSON.parse(text.split("\n").find((l) => l.startsWith("data:")).slice(5)).result;
  return res.isError ? { error: res.content[0].text } : JSON.parse(res.content[0].text);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const REPORT = "## 何の話か\n棚の件です。\n\n## あなたの分\n1つだけあります";

const original = (await human("GET", "/api/frames?only=settings")).settings;
await human("PUT", "/api/frames", {
  categories: [{ id: "mp-home", name: "MP1744家" }, { id: "mp-work", name: "MP1744仕事" }],
  restId: null,
  rules: [{ kind: "tag", value: "mp1744h", categoryId: "mp-home" }, { kind: "tag", value: "mp1744w", categoryId: "mp-work" }],
  slots: [],
});
const made = [];
const mk = async (title, extra = {}) => {
  const t = (await human("POST", "/api/tasks", { title, status: "todo", assigneeType: "ai", assigneeId: ME, tags: ["mp1744h"], ...extra })).task;
  made.push(t.id);
  await wait(5);
  return t;
};
const browser = await chromium.launch();
try {
  const size = await mk("【MP1744棚】置く場所の幅を測る");
  const color = await mk("【MP1744棚】棚の色を決める");
  const lamp = await mk("【MP1744明かり】寝る前に読める明るさの明かりを、3つの店から選ぶ");
  await mk("【MP1744明かり】届いた明かりを付ける", { assigneeType: "human" });
  const bulb = await mk("MP1744 電球を捨てる");
  await mcp("ask_human", { task_id: bulb.id, purpose: "部屋を片付けるため", question: "## 何の話か\n電球を捨てる件です。\n\n## あなたの分\nどの日に出しますか", options: ["月曜", "金曜"] });
  await mcp("set_plan_note", { plan: "【MP1744棚】", purpose: "本を全部しまって、床を空けるため" });
  const ok1 = await mcp("complete_task", { id: size.id, purpose: "棚を選ぶため", report: "## 何の話か\n幅の件です。\n\n## あなたの分\nあなたの分は、ありません", decided: "幅は90cmまで。奥行きは30cm" });
  await human("PATCH", `/api/tasks/${size.id}`, { status: "done" });
  const ok2 = await mcp("complete_task", { id: color.id, report: REPORT, decisions: [{ ask: "棚の色は、どれにするか", options: ["白", "木の色"], background: "壁と床の色が違う", if_undecided: "注文できない" }] });
  check("報告を出せる", !ok1.error && !ok2.error, `${ok1.error} ${ok2.error}`);
  const set = await human("POST", "/api/chief/bottleneck", { action: "set", plan: "label:MP1744明かり", task: lamp.id });
  check("今の詰まりを決められる", !!set.bottleneck, JSON.stringify(set));
  const split = await mcp("create_task", { title: "MP1744 本を減らすかを考える", status: "todo", assigneeType: "ai", tags: ["mp1744w"], split_from: `#${color.seq}` });
  made.push(split.task?.id);
  check("分ける元を付けて、タスクを作れる", !!split.task, split.error);

  const open = async (viewport, dark = false) => {
    const small = viewport.width < 800;
    const ctx = await browser.newContext({ viewport, colorScheme: dark ? "dark" : "light", hasTouch: small, isMobile: small, timezoneId: "Asia/Tokyo" });
    const [name, value] = cookie.split("=");
    await ctx.addCookies([{ name, value, url: B }]);
    const p = await ctx.newPage();
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(`${B}/themes`);
    await p.locator(".map-branch").first().waitFor({ timeout: 15_000 });
    return p;
  };
  const branch = (p, name) => p.locator(".map-branch", { hasText: name });

  for (const [w, h, dark] of [[1280, 900, false], [390, 844, false], [320, 640, true]]) {
    const p = await open({ width: w, height: h }, dark);
    const tag = `${w}px`;
    check(`${tag}: 見出しは「頭の地図」`, (await p.locator("h1").textContent()) === "頭の地図");
    const shelf = branch(p, "MP1744棚");
    const light = branch(p, "MP1744明かり");
    const head = await shelf.locator(".map-branch-head").innerText();
    check(`${tag}: 畳んだ行に、あなたの番と、決める事が出る`, head.includes("あなたが決める") && head.includes("次: 棚の色は、どれにするか(あなたが決める)") && head.includes(`#${color.seq}`), head);
    const lh = await light.locator(".map-branch-head").innerText();
    check(`${tag}: 今の詰まりの印と、次に見るタスク`, lh.includes("今の詰まり") && lh.includes("AIの番") && lh.includes("明かりを、3つの店から選ぶ"), lh);
    const sum = Number(/(\d+)つ/.exec(await p.locator(".map-sum").innerText())?.[1]);
    check(`${tag}: 上に、あなたが決めると進む計画の数`, sum === (await p.locator(".map-tag.you", { hasText: "あなたが決める" }).count()), String(sum));
    check(`${tag}: 計画に入っていないタスクは、件数で出す`, (await p.locator(".theme-card", { hasText: "MP1744家" }).locator(".map-singles").textContent()).includes("1件(あなたが決める物 1件)"));

    await shelf.locator(".map-branch-head").click();
    const body = shelf.locator(".map-branch-body");
    const text = await body.innerText();
    check(`${tag}: 開くと、3行が出る`, ["本を全部しまって、床を空けるため", "幅は90cmまで。奥行きは30cm", "棚の色は、どれにするか"].every((t) => text.includes(t)), text);
    check(`${tag}: 残りのタスクだけが並び、済んだ物は数`, (await body.locator(".map-leaf").count()) === 1 && text.includes("済んだタスク 1件"), text);
    await body.locator(".map-link .task-ref-title").first().waitFor({ timeout: 10_000 }).catch(() => {});
    check(`${tag}: 分かれた話が、題名つきで出る`, (await body.locator(".map-link").innerText()).includes("本を減らすかを考える") && (await body.locator(".map-link").innerText()).includes("の話が分かれた"), text);
    const m = await p.evaluate(() => ({
      page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      low: [...document.querySelectorAll(".map-branch-head, .map-leaf, .map-singles")].filter((e) => e.getBoundingClientRect().height < 44).length,
      out: [...document.querySelectorAll(".themes-view *")].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.right > innerWidth + 0.5; }).length,
    }));
    check(`${tag}: 横にはみ出さない。押す所は高さ44px以上`, m.page <= 0 && m.out === 0 && m.low === 0, JSON.stringify(m));
    await p.screenshot({ path: `${SP}/mp1744-${w}.png`, fullPage: true });
    if (w === 390) {
      await body.getByRole("button", { name: `#${color.seq} を開く` }).tap();
      await p.locator(".task-modal .title-input").waitFor({ timeout: 10_000 });
      check("次に決まれば進む事から、そのタスクが開く", (await p.locator(".task-modal .title-input").inputValue()).includes("棚の色を決める"));
      await p.locator(".task-modal .modal-close").tap();
      await p.locator(".task-modal").waitFor({ state: "detached", timeout: 10_000 });
      if (!(await body.isVisible())) await shelf.locator(".map-branch-head").click();
      await body.locator(".map-leaf").first().tap();
      await p.locator(".task-modal .title-input").waitFor({ timeout: 10_000 });
      check("タスクを押すと、そのタスクが開く", (await p.locator(".task-modal .title-input").inputValue()).includes("棚の色を決める"));
    }
    await p.context().close();
  }

  // 決まった事の後に、あなたが書いた言葉がある時
  await wait(2100);
  await human("POST", `/api/tasks/${color.id}/comments`, { text: "やっぱり、幅から考え直したい" });
  const p = await open({ width: 390, height: 844 });
  await branch(p, "MP1744棚").locator(".map-branch-head").tap();
  check("あなたの言葉の方が新しければ、「古いかもしれない」と出す", (await branch(p, "MP1744棚").locator(".gist-old").count()) === 1);
  await p.context().close();
  const key = await fetch(`${B}/api/themes/map`, { headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": ME } });
  check("AI の鍵では読めない", key.status === 403, String(key.status));
} finally {
  for (const id of made) await human("PATCH", `/api/tasks/${id}`, { status: "archived" });
  await human("PUT", "/api/frames", original);
  await browser.close();
}
check("画面の失敗が無い", errors.length === 0, errors.join(" | "));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
