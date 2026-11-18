import { chromium } from "playwright-core";
// #740: 説明の欄のコードの囲み(```)を、編集の画面に替わらずに写せる。
// 囲みの右上にコピーの印を付け、囲みの中を押しても編集に替えない。文字をなぞって選んだ時も替えない。
// 囲みの外を押すと、今までどおり編集に替わる。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];

const COMMAND = "cd ~/work && npm run build -- --verbose";
const req = async (method, path, data) =>
  (await fetch(`${B}${path}`, { method, headers: { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": "e2e:seed" }, body: data ? JSON.stringify(data) : undefined })).json();
const { task } = await req("POST", "/api/tasks", {
  title: "CB740 端末でビルドする",
  status: "todo",
  assigneeType: "human",
  description: `次のコマンドを打つ。\n\n\`\`\`\n${COMMAND}\n\`\`\`\n\n終わったら結果を書く。`,
});

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: B });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
p.on("pageerror", (e) => errors.push(String(e)));
await p.goto(`${B}/tasks/${task.id}`);
const desc = p.locator(".desc-render");
const block = desc.locator(".code-block");
await block.waitFor({ timeout: 10_000 });
const editing = async () => (await p.locator(".desc-render").count()) === 0;

// 1. 囲みにコピーの印があり、押すとコマンドだけが写る。編集には替わらない
const copy = block.getByRole("button", { name: "コードをコピー" });
check("the code block has a copy button", (await copy.count()) === 1);
await p.evaluate(() => navigator.clipboard.writeText("(まだ写していない)"));
await copy.click();
await p.waitForTimeout(300);
check("the copy button copies only the command", (await p.evaluate(() => navigator.clipboard.readText())) === COMMAND, await p.evaluate(() => navigator.clipboard.readText()));
check("copying does not open the editor", !(await editing()));
await p.screenshot({ path: `${SP}/cb740-desc.png` });

// 2. 囲みの中を押しても、編集に替わらない
await block.locator("pre").click();
await p.waitForTimeout(300);
check("clicking inside the code block does not open the editor", !(await editing()));

// 3. 囲みの外の文字をなぞって選んでも、編集に替わらない
const para = desc.locator("p", { hasText: "終わったら結果を書く" });
const box = await para.boundingBox();
await p.mouse.move(box.x + 2, box.y + box.height / 2);
await p.mouse.down();
await p.mouse.move(box.x + box.width - 2, box.y + box.height / 2, { steps: 8 });
await p.mouse.up();
await p.waitForTimeout(300);
check("selecting text does not open the editor", !(await editing()), await p.evaluate(() => window.getSelection()?.toString()));

// 4. 囲みの外を押すと、今までどおり編集に替わる
await p.evaluate(() => window.getSelection()?.removeAllRanges());
await para.click();
await p.waitForTimeout(300);
check("clicking outside the code block still opens the editor", await editing());
await ctx.close();

// 5. コメントのコードの囲みにも、同じコピーの印が付く
await req("POST", `/api/tasks/${task.id}/comments`, { text: `打つ物:\n\`\`\`\n${COMMAND}\n\`\`\`` });
const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await ctx2.grantPermissions(["clipboard-read", "clipboard-write"], { origin: B });
await ctx2.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const q = await ctx2.newPage();
q.on("pageerror", (e) => errors.push(String(e)));
await q.goto(`${B}/tasks/${task.id}`);
const commentCopy = q.locator(".comment-card .code-block").getByRole("button", { name: "コードをコピー" });
await commentCopy.first().waitFor({ timeout: 10_000 }).catch(() => {});
check("a comment's code block has the copy button too", (await commentCopy.count()) === 1);
await commentCopy.first().tap().catch(() => commentCopy.first().click());
await q.waitForTimeout(300);
check("the comment's copy button copies the command", (await q.evaluate(() => navigator.clipboard.readText())) === COMMAND);
await q.screenshot({ path: `${SP}/cb740-phone.png` });
await ctx2.close();

// 6. 2行以上の囲みは、行ごとにも写せる(人間が「コマンド1行毎にコピーできたほうがいい」と差し戻した)
const LINE1 = "sudo apt-get update";
const LINE2 = "sudo apt-get install -y curl";
const LONG = `https://example.com/releases/latest/download/${"installer-".repeat(6)}Linux-x86_64.sh`;
const multi = (await req("POST", "/api/tasks", {
  title: "CB740 2行のコマンド",
  status: "todo",
  assigneeType: "human",
  description: `\`\`\`\n${LINE1}\n\n${LINE2}\n\`\`\`\n\nwget "${LONG}"`,
})).task;
const ctx3 = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await ctx3.grantPermissions(["clipboard-read", "clipboard-write"], { origin: B });
await ctx3.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const r = await ctx3.newPage();
r.on("pageerror", (e) => errors.push(String(e)));
await r.goto(`${B}/tasks/${multi.id}`);
const mblock = r.locator(".desc-render .code-block");
await mblock.waitFor({ timeout: 10_000 });
const lineCopies = mblock.getByRole("button", { name: "この行をコピー" });
check("multi-line: each non-empty line has its own copy button", (await lineCopies.count()) === 2, String(await lineCopies.count()));
await lineCopies.nth(1).click();
await r.waitForTimeout(300);
check("multi-line: a line button copies only that line", (await r.evaluate(() => navigator.clipboard.readText())) === LINE2, await r.evaluate(() => navigator.clipboard.readText()));
check("multi-line: the line button does not open the editor", (await r.locator(".desc-render").count()) === 1);
await mblock.getByRole("button", { name: "コードをコピー" }).click();
await r.waitForTimeout(300);
check("multi-line: the block button still copies all lines", (await r.evaluate(() => navigator.clipboard.readText())) === `${LINE1}\n\n${LINE2}`);
// 選んで写しても、行のコピーの印の文字は混ざらない
const selected = await mblock.locator("pre").evaluate((el) => {
  const range = document.createRange();
  range.selectNodeContents(el);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  return sel.toString();
});
check("multi-line: selecting the block gives just the commands", selected === `${LINE1}\n\n${LINE2}`, JSON.stringify(selected));
await r.evaluate(() => window.getSelection()?.removeAllRanges());
await r.screenshot({ path: `${SP}/cb740-multi.png` });

// 7. 長い URL は、見た目は「…」で縮めても、文字は全部置く(なぞって写すと、縮んだまま貼られていた)
const link = r.locator(".desc-render a.long-url");
check("long URL: the link keeps the whole URL as its text", (await link.textContent()) === LONG, await link.textContent());
check("long URL: the link is shortened only by style", (await link.evaluate((el) => getComputedStyle(el).textOverflow)) === "ellipsis");
await ctx3.close();

check("no page errors", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
