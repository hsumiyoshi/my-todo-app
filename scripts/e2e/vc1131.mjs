import http from "node:http";
import { chromium } from "playwright-core";
// #1131 聞き取りの作り直し。Omi の会話1つを1件1行にし、録った日ごとに並べる。話すそばの文字起こしは下書きで、
// Omi の会話が届いたら置き換わる。開発者API の鍵を入れると、取り込みと「意味で探す」が使える(偽の Omi を立てて試す)。
// scripts/e2e/run.sh から起動する(サーバーは OMI_API_BASE をこの偽の Omi に向け、VOICE_GAP_SEC=3)
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const MOCK_PORT = Number(process.env.OMI_MOCK_PORT ?? 4026);
const DEV_KEY = "omi_dev_e2e1131abcdef";
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 偽の Omi(開発者API)。断る時は deny を true にする
let deny = false;
const hits = [];
let omiIdHere = "vc-omi-1";
const mock = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  hits.push({ path: u.pathname, auth: req.headers.authorization });
  const send = (status, body) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  if (deny || req.headers.authorization !== `Bearer ${DEV_KEY}`) return send(401, { detail: "invalid key" });
  if (u.pathname === "/v1/dev/user/conversations") return send(200, []);
  if (u.pathname === "/v1/dev/user/conversations/search")
    return send(200, {
      conversations: [
        { id: omiIdHere, started_at: new Date().toISOString(), structured: { title: "VC1131 遠足の持ち物" } },
        { id: "vc-remote", started_at: new Date(Date.now() - 3 * 86_400_000).toISOString(), structured: { title: "VC1131 歯医者の予約", emoji: "🦷", overview: "来週の火曜" } },
      ],
      message: null,
    });
  return send(404, { detail: "Not found" });
});
await new Promise((r) => mock.listen(MOCK_PORT, "127.0.0.1", r));

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const cookie = (await ctx.cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
  const human = (path, init = {}) => fetch(`${B}${path}`, { ...init, headers: { Cookie: cookie, "content-type": "application/json", ...(init.headers ?? {}) } });
  const key = (await (await human("/api/voice/settings")).json()).key;
  const omiPost = (body) => fetch(`${B}/api/voice/omi?key=${encodeURIComponent(key)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  // 1. 話すそばの文字起こし: 下書きが「話している途中」で出る
  const live = await omiPost({ segments: [{ id: "vc-live-1", text: "VC1131 下書きの文です", speaker: "SPEAKER_00", is_user: true, start: 0, end: 2 }], session_id: "u" });
  check("setup: a live transcript arrived", live.ok);
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${B}/voice`);
  const rows = p.locator(".voice-list > li.voice-item");
  check("the draft shows as one row", await rows.first().waitFor({ timeout: 10_000 }).then(() => true, () => false));
  check("the draft is marked 話している途中", ((await rows.first().locator(".voice-state").textContent()) ?? "").includes("話している途中"));
  const draftId = Number((await rows.first().getAttribute("id"))?.replace("voice-", ""));
  check("today's group has a date heading", ((await p.locator(".voice-day-head").first().textContent()) ?? "").includes("1件"));

  // 2. Omi の会話(全文と要約つき)が届くと、下書きが置き換わる
  const now = Date.now();
  const memory = await omiPost({
    id: omiIdHere,
    started_at: new Date(now - 20_000).toISOString(),
    finished_at: new Date(now + 5_000).toISOString(),
    transcript_segments: [
      { text: "VC1131 水筒を出しておいて", speaker: "SPEAKER_00", speakerId: 0, is_user: true, start: 0, end: 2 },
      { text: "VC1131 雨具もいるね", speaker: "SPEAKER_01", speakerId: 1, speaker_name: "田中さん", is_user: false, start: 3, end: 5 },
      { text: "VC1131 名前の無い人", speaker: "SPEAKER_02", speakerId: 2, speaker_name: "Speaker 2", is_user: false, start: 6, end: 7 },
    ],
    structured: { title: "VC1131 遠足の持ち物", emoji: "🎒", overview: "金曜の遠足に、水筒と雨具を持たせる", action_items: [{ description: "VC1131 雨具を出す", completed: false }], events: [] },
    apps_response: [],
    discarded: false,
  });
  check("setup: the Omi conversation arrived", memory.ok);
  // 1日前に録って、今届いた会話(本体に録りためた物)
  await omiPost({
    id: "vc-omi-old",
    started_at: new Date(now - 86_400_000).toISOString(),
    finished_at: new Date(now - 86_400_000 + 60_000).toISOString(),
    transcript_segments: [{ text: "VC1131 昨日の会話", is_user: true, start: 0, end: 1 }],
    structured: { title: "VC1131 昨日の買い物", emoji: "🛒", overview: "牛乳を買う" },
  });
  await p.reload();
  await rows.first().waitFor({ timeout: 10_000 });
  const today = p.locator(".voice-day").first();
  check("today has one row (the draft was replaced, not doubled)", (await today.locator("li.voice-item").count()) === 1);
  const row = today.locator("li.voice-item").first();
  check("the row shows the Omi title with its emoji", ((await row.locator(".voice-title").textContent()) ?? "").includes("🎒 VC1131 遠足の持ち物"));
  check("the row waits for the voice AI (要約待ち)", ((await row.locator(".voice-state").textContent()) ?? "").includes("要約待ち"));
  check("the row is collapsed: no summary yet", (await row.locator(".voice-body").count()) === 0);
  await row.locator("button.voice-row").click();
  check("opening shows Omi's summary", ((await row.locator(".voice-omi").textContent()) ?? "").includes("水筒と雨具"));
  check("opening shows Omi's action item", ((await row.locator(".voice-omi-items").textContent()) ?? "").includes("VC1131 雨具を出す"));
  await row.getByRole("button", { name: /全文を見る/ }).click();
  const segs = row.locator(".voice-segments li");
  await segs.first().waitFor({ timeout: 5000 });
  const segText = (await row.locator(".voice-segments").textContent()) ?? "";
  check("the full text is Omi's transcript", segText.includes("VC1131 水筒を出しておいて") && segText.includes("VC1131 雨具もいるね"), segText);
  check("the draft text is gone (no double copy)", !((await p.locator("main").textContent()) ?? "").includes("VC1131 下書きの文です"));
  check("a named speaker shows the name", ((await segs.nth(1).locator(".voice-speaker").textContent()) ?? "") === "田中さん");
  check("an unnamed speaker shows as 相手(番号)", ((await segs.nth(2).locator(".voice-speaker").textContent()) ?? "") === "相手(2)");
  const days = await p.locator(".voice-day-head").allTextContents();
  check("yesterday's conversation sits in its own day, after today", days.length === 2 && days[1].includes("1件"), JSON.stringify(days));
  check("yesterday's row shows its Omi title", ((await p.locator(".voice-day").nth(1).textContent()) ?? "").includes("VC1131 昨日の買い物"));

  // 3. 前に配ったリンク(下書きの id)で開くと、取り込んだ先の会話が開く
  await p.goto(`${B}/voice#voice-${draftId}`);
  await rows.first().waitFor({ timeout: 10_000 });
  const opened = p.locator("li.voice-item.open");
  check("an old link to the draft opens the Omi conversation", await opened.waitFor({ timeout: 5000 }).then(async () => ((await opened.textContent()) ?? "").includes("VC1131 遠足の持ち物"), () => false));

  // 4. 言葉で探す
  await p.locator(".voice-search input[type=search]").fill("雨具");
  await p.getByRole("button", { name: "言葉で探す" }).click();
  const note = p.locator(".voice-search-note");
  check("word search finds the conversation", await note.waitFor({ timeout: 5000 }).then(async () => ((await note.textContent()) ?? "").includes("「雨具」の会話 1件"), () => false));
  check("the meaning search button is hidden without a key", (await p.getByRole("button", { name: "意味で探す" }).count()) === 0);
  await p.getByRole("button", { name: "探すのをやめる" }).click();
  await p.locator(".voice-day").first().waitFor({ timeout: 5000 });

  // 5. 設定は一番下。開発者API の鍵: 間違った鍵は断る。断られた鍵は止まった印を一番上に出す。直れば消える
  const order = await p.evaluate(() => {
    const list = document.querySelector(".voice-day");
    const settings = document.querySelector("#voice-settings");
    return !!(list && settings && list.compareDocumentPosition(settings) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  check("settings sit below the list", order);
  await p.locator("#voice-settings > summary").click();
  const keyInput = p.getByLabel("Omi の開発者API の鍵");
  await keyInput.fill("omi_mcp_wrongkey1234");
  await p.getByRole("button", { name: "入れる" }).click();
  check("an MCP key is refused with a reason", await p.locator(".app-toast", { hasText: "MCP の鍵" }).waitFor({ timeout: 5000 }).then(() => true, () => false));
  deny = true;
  await keyInput.fill(DEV_KEY);
  await p.getByRole("button", { name: "入れる" }).click();
  const banner = p.locator(".voice-banner");
  check("a refused key shows the stopped banner", await banner.waitFor({ timeout: 5000 }).then(async () => ((await banner.textContent()) ?? "").includes("鍵を断りました"), () => false));
  const sent = hits.filter((h) => h.auth === `Bearer ${DEV_KEY}`);
  check("the key went to Omi only in the Authorization header", sent.length >= 1 && sent.every((h) => !h.path.includes(DEV_KEY)));
  deny = false;
  await p.locator(".voice-omi-key").getByRole("button", { name: "外す" }).click();
  await p.locator(".voice-omi-key").waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
  check("the settings stay open after removing the key", await keyInput.isVisible());
  await keyInput.fill(DEV_KEY);
  await p.getByRole("button", { name: "入れる" }).click();
  check("a good key is accepted", await p.locator(".voice-omi-key", { hasText: "鍵が入っています" }).waitFor({ timeout: 5000 }).then(() => true, () => false));
  check("the banner goes away", await banner.waitFor({ state: "detached", timeout: 5000 }).then(() => true, () => false));
  check("the key text is not on the page", !((await p.content()) ?? "").includes(DEV_KEY));

  // 6. 意味で探す: こちらにある会話は1行で、まだ届いていない会話は題名だけ
  await p.locator(".voice-search input[type=search]").fill("歯医者");
  await p.getByRole("button", { name: "意味で探す" }).click();
  check(
    "meaning search shows Omi's matches",
    await note.waitFor({ timeout: 5000 }).then(async () => ((await note.textContent()) ?? "").includes("意味の近い会話 2件"), () => false)
  );
  const remote = p.locator("li.voice-item.remote");
  check("a match not here yet says it will arrive", ((await remote.textContent()) ?? "").includes("まだこちらに届いていない"));
  check("the local match is a normal row", ((await p.locator(".voice-list li.voice-item:not(.remote) .voice-title").first().textContent()) ?? "").includes("VC1131 遠足の持ち物"));

  // 7. スマホの幅で横にはみ出さない
  const overflow = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check("no sideways scroll at phone width", overflow <= 0, String(overflow));
  await p.screenshot({ path: new URL("./out/vc1131-phone.png", import.meta.url).pathname, fullPage: true });
  check("no page errors", errors.length === 0, errors.join(" | "));
  await ctx.close();
} finally {
  await browser.close();
  mock.close();
}
console.log(fail === 0 ? "ALL PASS" : `FAILED ${fail}`);
process.exit(fail === 0 ? 0 : 1);
