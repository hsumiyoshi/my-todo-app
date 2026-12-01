import { chromium } from "playwright-core";
// E2E: ログイン画面が、パスワードの保存(iPhone の「パスワード」アプリ・Edge)に残りやすい形か(#991)。
// 人間が iPad で入ろうとして、パスワードを忘れていた。iPhone にも保存されていなかった。
// 接続先は環境変数で渡す: E2E_BASE / E2E_PASSWORD
const __E2E = {
  base: process.env.E2E_BASE ?? "http://127.0.0.1:4024",
  password: process.env.E2E_PASSWORD ?? "testpass",
  chromium: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium",
};

const B = __E2E.base;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: __E2E.chromium });

for (const [label, opts] of [
  ["desktop", { viewport: { width: 1280, height: 900 } }],
  ["phone", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }],
]) {
  const p = await (await browser.newContext(opts)).newPage();
  await p.goto(`${B}/login`);
  await p.waitForSelector(".login-card input[type=password]");

  // 入力欄の印: 保存とその後の自動入力は、この印でパスワードの欄と名前の欄を見分ける
  const pw = p.locator(".login-card input[type=password]");
  check(`${label}: password field says current-password`, (await pw.getAttribute("autocomplete")) === "current-password");
  check(`${label}: password field has a name`, (await pw.getAttribute("name")) === "password");
  const name = p.locator(".login-card input[autocomplete=username]");
  check(`${label}: one username field`, (await name.count()) === 1);
  check(`${label}: username field holds the app name`, (await name.inputValue()) === "my-todo");

  // 名前の欄は見せない。場所も取らず、Tab でも止まらない
  const visibleInputs = await p.locator(".login-card input").evaluateAll((els) =>
    els.filter((el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 2 && r.height > 2 && cs.opacity !== "0"; }).length,
  );
  check(`${label}: only the password box is visible`, visibleInputs === 1, `visible=${visibleInputs}`);
  const card = await p.locator(".login-card").boundingBox();
  const title = await p.locator(".login-card strong").boundingBox();
  const box = await pw.boundingBox();
  // 題名の下は、gap の 12px だけ空けてパスワードの欄が来る(名前の欄が場所を取ると、40px ほど下がる)
  const below = box.y - (title.y + title.height);
  check(`${label}: password box sits right under the title`, below >= 8 && below <= 20, `gap=${Math.round(below)}`);
  check(`${label}: card still near top`, card.y < 160, `y=${card.y}`);
  check(`${label}: password box has focus first`, await pw.evaluate((el) => document.activeElement === el));
  // 名前の欄はパスワードの欄の前にあるので、戻る向き(Shift+Tab)で止まらないかを見る
  await p.keyboard.press("Shift+Tab");
  check(`${label}: Shift+Tab skips the hidden name`, await p.evaluate(() => document.activeElement?.getAttribute("autocomplete") !== "username"), await p.evaluate(() => document.activeElement?.outerHTML.slice(0, 60)));
  await pw.focus();
  await p.keyboard.press("Tab");
  check(`${label}: Tab goes to the login button`, await p.evaluate(() => document.activeElement?.tagName === "BUTTON"), await p.evaluate(() => document.activeElement?.outerHTML.slice(0, 60)));

  if (label === "desktop") {
    // 違うパスワード: その場で知らせ、画面は変えない
    await pw.fill("wrong-" + Date.now());
    await p.locator(".login-card button[type=submit]").click();
    await p.waitForSelector(".login-card .error-text");
    check("wrong password shows the error", (await p.locator(".login-card .error-text").textContent()) === "パスワードが違います");
    check("wrong password stays on /login", new URL(p.url()).pathname === "/login");
  }

  // 正しいパスワード: ページを読み直して移る(画面の中の移動だと、保存を出さない端末がある)
  await p.evaluate(() => { window.__beforeLogin = true; });
  await pw.fill(__E2E.password);
  await Promise.all([p.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 15000 }), p.locator(".login-card button[type=submit]").click()]);
  await p.waitForLoadState("load");
  check(`${label}: login leaves /login`, !new URL(p.url()).pathname.startsWith("/login"), p.url());
  check(`${label}: login reloads the page`, await p.evaluate(() => window.__beforeLogin !== true));
  const cookies = await p.context().cookies();
  check(`${label}: login sets the session cookie`, cookies.some((c) => c.name === "todo_session"));
}

await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
