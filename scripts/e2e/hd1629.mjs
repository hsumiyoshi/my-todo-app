import { chromium } from "playwright-core";
// #1629: スマホで、タスクの窓の上の帯に「#番号 題名」を出す。下へ読み進めると、どのタスクを見ているか分からなかった。
// 確かめる事: 開いた時も送った後も見える・長い題名は1行で切る・次へで移ると替わる・題名を直すと替わる・
// 前へ/次へ/× の大きさが前と同じで押せる・「← 戻る」が並ぶ時も番号が見える・幅320でも崩れない・PC には出さない
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => {
  if (!ok) fail++;
  console.log(ok ? "PASS" : "FAIL", n, info);
};
const errors = [];
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const post = async (p, b) => (await fetch(B + p, { method: "POST", headers: { Cookie: COOKIE, "content-type": "application/json", origin: B }, body: JSON.stringify(b) })).json();

const c = (await post("/api/tasks", { title: "HD1629 番号から開く先のタスク", status: "todo" })).task;
const lines = Array.from({ length: 60 }, (_, i) => `- 説明の${i + 1}行目`).join("\n");
const LONG = "HD1629 とても長い題名のタスクなので上の帯には全部は入らず途中で切れるはず";
const a = (await post("/api/tasks", { title: LONG, status: "todo", description: `先に #${c.seq} を見る\n${lines}` })).task;
const b = (await post("/api/tasks", { title: "HD1629 次", status: "todo", description: lines })).task;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const open = async (vp, extra, queue) => {
  const ctx = await browser.newContext({ viewport: vp, ...extra });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(B + "/todo");
  await p.waitForTimeout(800);
  await p.evaluate(([id, q]) => window.dispatchEvent(new CustomEvent("todo:open-task", { detail: { id, ...(q ? { queue: q } : {}) } })), [a.id, queue ? [a.id, b.id] : null]);
  await p.locator(".task-modal .title-input").waitFor({ timeout: 10_000 });
  await p.waitForTimeout(500);
  return { ctx, p };
};
/** 帯の中の物の位置と、真ん中を押すとその物に当たるか */
const bar = (p) =>
  p.evaluate(() => {
    const box = (sel) => {
      const el = document.querySelector(`.task-modal ${sel}`);
      if (!el || getComputedStyle(el).display === "none") return null;
      const r = el.getBoundingClientRect();
      const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return { x: r.x, y: r.y, r: r.right, w: Math.round(r.width), h: Math.round(r.height), hit: at === el || el.contains(at) };
    };
    const t = document.querySelector(".task-modal .modal-name-title");
    return {
      name: box(".modal-name"),
      id: box(".modal-name-id"),
      title: box(".modal-name-title"),
      text: document.querySelector(".task-modal .modal-name")?.textContent ?? "",
      cut: !!t && t.scrollWidth > t.clientWidth,
      prev: box('[aria-label="前のタスクへ"]'),
      next: box('[aria-label="次のタスクへ"]'),
      back: box(".modal-back"),
      close: box(".modal-close"),
    };
  });
const down = (p) =>
  p.evaluate(() => {
    const o = document.querySelector(".modal-overlay");
    o.scrollTop = 900;
    return o.scrollTop;
  });
const phone = { isMobile: true, hasTouch: true };
try {
  for (const width of [390, 320]) {
    const { ctx, p } = await open({ width, height: 844 }, phone, true);
    const n = `スマホ${width}`;
    let s = await bar(p);
    check(`1 ${n}: 開いた時に、番号と題名が出る`, s.text === `#${a.seq}${LONG}` && s.id?.hit && s.title?.w > 20, JSON.stringify(s));
    check(`1 ${n}: 長い題名は1行で切る`, s.cut && s.title.h < 30, `${s.title?.h}`);
    check(`1 ${n}: 前へ/次へ/× と重ならない`, s.name.r <= s.prev.x && s.next.r <= s.close.x, JSON.stringify([s.name.r, s.prev.x, s.next.r, s.close.x]));
    check(`1 ${n}: 前へ/次へは高さ44px のまま・次へと × を押せる`, s.prev.h === 44 && s.next.h === 44 && s.next.hit && s.close.hit && s.close.w >= 32, JSON.stringify([s.prev, s.next, s.close]));
    const y = await down(p);
    await p.waitForTimeout(300);
    s = await bar(p);
    check(`2 ${n}: 下へ読み進めても、番号と題名が上に残る`, y > 300 && s.id?.hit && s.title?.hit && s.id.y >= 0 && s.id.y < 60, JSON.stringify([y, s.id]));
    if (width === 390) await p.screenshot({ path: `${SP}/hd1629-phone.png` });
    await p.locator('.task-modal [aria-label="次のタスクへ"]').tap();
    await p.waitForFunction((t) => document.querySelector(".task-modal .modal-name")?.textContent === t, `#${b.seq}HD1629 次`, { timeout: 10_000 }).catch(() => {});
    s = await bar(p);
    check(`3 ${n}: 次へで移ると、出す物も替わる`, s.text === `#${b.seq}HD1629 次` && (width === 320 || !s.cut), s.text);
    check(`3 ${n}: 横に動かない`, (await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 0);
    await p.locator(".task-modal .modal-close").tap();
    await p.locator(".modal-overlay").waitFor({ state: "detached", timeout: 5_000 }).catch(() => {});
    check(`3 ${n}: × で閉じる`, (await p.locator(".modal-overlay").count()) === 0);
    await ctx.close();
  }
  {
    // 説明の中の番号から開くと、「← 戻る」も帯に並ぶ
    const { ctx, p } = await open({ width: 390, height: 844 }, phone, true);
    await p.locator(".task-modal .task-ref", { hasText: `#${c.seq}` }).first().tap();
    await p.locator(".ref-peek-open").tap();
    await p.locator(".task-modal .modal-back").waitFor({ timeout: 10_000 });
    await p.waitForFunction((t) => document.querySelector(".task-modal .modal-name")?.textContent?.startsWith(t), `#${c.seq}`, { timeout: 10_000 }).catch(() => {});
    const s = await bar(p);
    check("4 「← 戻る」が並ぶ時も、番号が見える", s.id?.hit && s.name.r <= s.back.x + 0.5 && s.id.r <= s.name.r + 0.5, JSON.stringify(s));
    check("4 「← 戻る」「次へ」「×」は枠の中・押せる", s.back.hit && s.close.hit && s.close.r <= 390 && s.back.h === 44, JSON.stringify([s.back, s.close]));
    await p.screenshot({ path: `${SP}/hd1629-back.png` });
    await ctx.close();
  }
  {
    // 前へ/次へが無い時は、× の左が全部、題名の場所になる
    const { ctx, p } = await open({ width: 390, height: 844 }, phone, false);
    const s = await bar(p);
    check("5 前へ/次へが無い時も出る", s.text.startsWith(`#${a.seq}`) && !s.next && s.name.w > 280, JSON.stringify(s.name));
    // 題名を直すと、帯も替わる
    await p.locator(".task-modal .title-input").fill("HD1629 直した題名");
    await p.locator(".task-modal .title-input").blur();
    await p.waitForFunction(() => document.querySelector(".task-modal .modal-name-title")?.textContent === "HD1629 直した題名", null, { timeout: 10_000 }).catch(() => {});
    check("5 題名を直すと、帯も替わる", (await bar(p)).text === `#${a.seq}HD1629 直した題名`, (await bar(p)).text);
    await ctx.close();
  }
  {
    const { ctx, p } = await open({ width: 1280, height: 900 }, {}, true);
    const s = await bar(p);
    check("6 PC には帯が無いので、出さない", s.name === null && s.next.hit && s.close.hit, JSON.stringify(s.name));
    await ctx.close();
  }
} finally {
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | ").slice(0, 200));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
