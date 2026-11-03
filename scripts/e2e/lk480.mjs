import { chromium } from "playwright-core";
// #480: 関連資料に、URL だけでなく説明を付ける。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, timezoneId: "Asia/Tokyo" });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const api = async (method, path, data) =>
  (await ctx.request.fetch(`${B}${path}`, { method, data, headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "e2e:seed" } })).json();
const task = (await api("POST", "/api/tasks", { title: "LK480 資料の説明", status: "todo", assigneeType: "human", links: ["https://example.com/plain"] })).task;
const links = async () => {
  await new Promise((r) => setTimeout(r, 1800));
  return (await api("GET", `/api/tasks/${task.id}`)).task.links;
};
const p = await ctx.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));
await p.goto(`${B}/tasks/${task.id}`);
await p.locator(".link-item").first().waitFor({ timeout: 10_000 });

// 説明を書いて足す。「[説明](URL)」の1行で持ち、画面では説明を上に、URL を下に出す
await p.getByLabel("足す資料のパス/URL").fill("https://example.com/quote");
await p.getByLabel("足す資料の説明").fill("見積書の控え");
await p.getByLabel("足す資料の説明").press("Enter");
const after = await links();
check("a link added with a description is saved as [説明](URL)", JSON.stringify(after) === JSON.stringify(["https://example.com/plain", "[見積書の控え](https://example.com/quote)"]), JSON.stringify(after));
const added = p.locator(".link-item").nth(1);
check("the description shows above the URL", ((await added.locator(".link-label").textContent()) ?? "") === "見積書の控え" && ((await added.locator("a.link-text").textContent()) ?? "") === "https://example.com/quote");
check("the URL still opens the page itself", (await added.locator("a.link-text").getAttribute("href")) === "https://example.com/quote");
check("both add boxes are cleared", (await p.getByLabel("足す資料のパス/URL").inputValue()) === "" && (await p.getByLabel("足す資料の説明").inputValue()) === "");

// 説明の無い資料に、後から説明を付ける
await p.locator(".link-item").first().getByRole("button", { name: "説明を付ける" }).click();
await p.getByLabel("資料の説明", { exact: true }).fill("元の資料");
await p.getByLabel("資料の説明", { exact: true }).press("Enter");
const labeled = await links();
check("an existing link gets a description later", labeled?.[0] === "[元の資料](https://example.com/plain)", JSON.stringify(labeled));
// 説明を消すと、URL だけに戻る
await p.locator(".link-item").first().getByRole("button", { name: "説明を直す" }).click();
await p.getByLabel("資料の説明", { exact: true }).fill("");
await p.getByLabel("資料の説明", { exact: true }).press("Enter");
const cleared = await links();
check("clearing the description leaves the URL alone", cleared?.[0] === "https://example.com/plain", JSON.stringify(cleared));
await p.screenshot({ path: `${SP}/lk480.png`, fullPage: true });

// 作業指示書では Markdown のリンクとして読める
const brief = await api("GET", `/api/tasks/${task.id}/briefing`);
check("the briefing lists the link with its description", JSON.stringify(brief).includes("- [見積書の控え](https://example.com/quote)"), JSON.stringify(brief).slice(0, 300));
check("no page errors", errors.length === 0, errors.join(" | "));

await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
