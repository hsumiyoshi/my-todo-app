import { chromium } from "playwright-core";
// #1785: 質問に答えた後も、質問の全文を読み返せる。答えのコメントには頭の200字だけが残り、続きを読む所が無かった。
// 確かめる事: 長い質問に答えたコメントの下に「質問の全文を読む」が出て、押すと全文と、選べた物が開く。
// 短い質問には出さない。スマホ(320・390)と PC、暗い画面で横にはみ出さない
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
const login = await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
const call = async (method, path, data, ai = false) => {
  const who = ai ? { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "claude-code:app-dev" } : { Cookie: cookie };
  const r = await fetch(`${B}${path}`, { method, headers: { ...who, "content-type": "application/json" }, body: data ? JSON.stringify(data) : undefined });
  return { status: r.status, json: await r.json().catch(() => ({})) };
};
const LONG = `## 何の話か
新しい本棚を、どの壁に置くかの件です。先週、2つの壁の長さを測りました。

- 窓側の壁は、180cm です。日が当たるので、本の背の色が少しずつ薄くなります
- 入口側の壁は、150cm です。日は当たりませんが、扉を開けた時に、棚の角まで10cm しか空きません
- どちらの壁も、棚を留める下地があります。後から動かす時は、本を全部出す必要があります
- 店の人は、よく読む本が多いなら入口側、飾る本が多いなら窓側を勧めていました

## あなたの分
どちらの壁に置くかを、1つ選んでください`;
const browser = await chromium.launch();
let id = null;
try {
  id = (await call("POST", "/api/tasks", { title: "AQ1785 本棚の置き場所を決める", status: "todo", assigneeType: "ai", assigneeId: "claude-code:app-dev" })).json.task.id;
  for (const [text, answer] of [["AQ1785 色は白でよいですか", "はい"], [LONG, "入口側の壁"]]) {
    const q = (await call("POST", "/api/questions", { taskId: id, text, options: text === LONG ? ["窓側の壁", "入口側の壁"] : ["はい", "いいえ"], purpose: "本を片付けるため" }, true)).json.question;
    const r = await call("POST", `/api/questions/${q?.id}/answer`, { answer });
    check(`答えられる(${answer})`, r.status === 200, JSON.stringify(r.json).slice(0, 200));
  }
  for (const [width, height, scheme] of [[390, 844, "light"], [320, 640, "dark"], [1280, 900, "light"]]) {
    const small = width < 800;
    const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, colorScheme: scheme, hasTouch: small, isMobile: small, timezoneId: "Asia/Tokyo" });
    const [name, ...v] = cookie.split("=");
    await ctx.addCookies([{ name, value: v.join("="), url: B }]);
    const p = await ctx.newPage();
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(`${B}/tasks/${id}`);
    const card = p.locator(".comment-card", { hasText: "本棚を、どの壁に" });
    await card.waitFor({ timeout: 15_000 });
    check(`${width}: 「質問の全文を読む」は、長い質問の答えにだけ出る`, (await p.locator(".asked-toggle").count()) === 1 && (await card.locator(".asked-toggle").count()) === 1);
    check(`${width}: 押すまでは、続きを出さない`, !(await card.innerText()).includes("1つ選んでください"));
    const sum = card.locator(".asked-toggle");
    check(`${width}: 押す所の高さは44px以上`, ((await sum.boundingBox())?.height ?? 0) >= 44);
    await sum.scrollIntoViewIfNeeded();
    await (small ? sum.tap() : sum.click());
    const text = await card.innerText();
    check(`${width}: 開いた時は、途中で切れた文を重ねて出さない`, text.split("先週、2つの壁の長さ").length === 2 && !text.includes("(質問:"), text);
    check(`${width}: 全文と、選べた物と、選んだ答えが出る`, ["店の人は、よく読む本が多いなら入口側", "1つ選んでください", "窓側の壁"].every((t) => text.includes(t)) && /入口側の壁\s*\(選んだ答え\)/.test(text), text);
    check(`${width}: 横にはみ出さない`, await p.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth));
    await card.scrollIntoViewIfNeeded();
    await p.screenshot({ path: `${SP}/aq1785-${width}.png` });
    await ctx.close();
  }
} finally {
  if (id) await call("PATCH", `/api/tasks/${id}`, { status: "archived" });
  await browser.close();
}
check("画面の失敗が無い", errors.length === 0, errors.join(" | "));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
