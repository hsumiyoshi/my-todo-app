import { chromium } from "playwright-core";
// #406: 記録庫。ショートカットと Edge の拡張の代わりに送り、1日ごとの画面に出るかを確かめる。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, timezoneId: "Asia/Tokyo" });
// 流す時刻で結果が変わらないよう、ブラウザの時計を今日の正午(日本時間)から始め、記録もその時刻から数えて送る。
// 本当の時刻から数えると、0時台に流した時に、60分前・40分前の点が前の日に入り、今日の画面の「位置 8」が出なかった。
// サーバーは1日先までの時刻を受けるので、0時台に流しても正午の記録を断らない。
// 時計は止めずに進める(clock.install)。止めると(setFixedTime)、大きい地図のタイルが透明のまま残る
const NOW = new Date(`${new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" })}T12:00:00+09:00`);
await ctx.clock.install({ time: NOW });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));

await p.goto(`${B}/lifelog`);
await p.locator(".empty", { hasText: "この日の記録はありません" }).waitFor({ timeout: 10_000 });
check("the page opens on today, empty", true);
await p.locator(".lifelog-settings > summary").click();
// 鍵は設定を開いた後に読み込んで入る。入る前に読むと空の鍵で送り、401 になる(#457 で見つけた揺れ)
const keyBox = p.getByLabel("記録庫の鍵");
for (let i = 0; i < 100 && !(await keyBox.inputValue()); i++) await p.waitForTimeout(100);
const url = await p.getByLabel("受け口の URL").inputValue();
const key = await keyBox.inputValue();
check("the settings show the endpoint and the key", url.endsWith("/api/lifelog/in") && key.length >= 30, url);
check("the intake panel says nothing has arrived yet", ((await p.locator(".lifelog-intake").textContent()) ?? "").includes("まだ受けていない"));
// 設定の手順は画面の中に出す(差し戻し「設定手順はどこに?」)。拡張は ZIP でダウンロードできる
await p.getByText("Overland(iPhone)の設定").click();
check("the Overland steps are on the page", ((await p.locator(".lifelog-howto").first().textContent()) ?? "").includes("Receiver Endpoint"));
await p.getByText("Edge の拡張(Windows)の入れ方").click();
const href = await p.getByRole("link", { name: "拡張をダウンロード" }).getAttribute("href");
const zip = await p.evaluate(async (h) => {
  const r = await fetch(h);
  const b = new Uint8Array(await r.arrayBuffer());
  return { status: r.status, type: r.headers.get("content-type"), head: String.fromCharCode(b[0], b[1]), text: new TextDecoder().decode(b) };
}, href);
check("the extension downloads as a zip", zip.status === 200 && zip.type === "application/zip" && zip.head === "PK" && zip.text.includes("edge-lifelog/manifest.json"), `${zip.status} ${zip.type}`);

// ショートカットと Edge の拡張の代わりに送る
const send = (body, k = key) =>
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "X-Lifelog-Key": k }, body: JSON.stringify(body) });
check("a wrong key is refused", (await send({ type: "app", at: new Date().toISOString(), app: "x", action: "open" }, "wrong")).status === 401);
const now = NOW.getTime();
const at = (minAgo) => new Date(now - minAgo * 60_000).toISOString();
const today = new Date(now).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
const results = [
  await send({ type: "location", at: at(4), lat: 35.6812, lon: 139.7671, place: "東京駅", event: "arrive" }),
  await send({ type: "payment", at: at(3), merchant: "駅のカフェ", amount: 1280, card: "楽天カード" }),
  await send({ type: "app", at: at(2), app: "Safari", action: "open" }),
  await send({ type: "health", date: today, steps: 8123, distance_km: 5.6, floors: 12 }),
  await send({ events: [{ type: "web", at: now - 60_000, url: "https://example.com/page?token=secret", title: "例のページ", local: false }] }),
];
check("one record of each kind is accepted", results.every((r) => r.status === 200), results.map((r) => r.status).join(","));
check("a bad record is refused with a reason", (await send({ type: "app", at: at(1), app: "x" })).status === 400);
// Overland の代わりに送る(鍵は Bearer、本文は GeoJSON の点の配列)
// 点は南西から北東へ少しずつ動く(#422 の線を確かめるため)
const point = (minAgo, step) => ({ type: "Feature", geometry: { type: "Point", coordinates: [139.70 + step * 0.004, 35.66 + step * 0.003] }, properties: { timestamp: at(minAgo), horizontal_accuracy: 10, motion: ["walking"] } });
const overland = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` }, body: JSON.stringify({ locations: [point(10, 0), point(9, 1), point(8, 2)] }) });
check("Overland points are accepted with result ok", overland.status === 200 && (await overland.json()).result === "ok");
// 受け口の様子: 最後に受けた送りと、最後に断った送り(理由つき)が設定の中に出る(差し戻し「2通目以降が来ない」)
await p.getByRole("button", { name: "様子を読み直す" }).click();
await p.locator(".lifelog-intake", { hasText: "新しく3件" }).waitFor({ timeout: 10_000 });
const intake = (await p.locator(".lifelog-intake").textContent()) ?? "";
check("the intake panel shows the last batch and the last refusal", intake.includes("新しく3件(送り直し0件・捨てた0件)") && intake.includes("(400)"), intake);

await p.reload();
await p.locator(".lifelog-item").nth(4).waitFor({ timeout: 10_000 });
const rows = await p.locator(".lifelog-item").allTextContents();
// 新しい順に並ぶ(#414)。位置の点のまとまりは、古い〜新しいの時刻で出す
check("the day lists web, app, payment, location and the points, newest first", rows.length === 5 && rows[0].includes("例のページ") && rows[1].includes("Safari を開いた") && rows[2].includes("駅のカフェ") && rows[3].includes("東京駅") && rows[4].includes("位置の点 3件"), JSON.stringify(rows));
const hm = (minAgo) => new Date(now - minAgo * 60_000).toLocaleTimeString("ja-JP", { timeZone: "Asia/Tokyo", hour: "2-digit", minute: "2-digit" });
check("the Overland points are grouped with their motion, oldest to newest", rows[4].includes("歩き") && rows[4].includes(`${hm(10)}〜${hm(8)}`), rows[4]);
await p.locator(".kind-track").getByRole("button", { name: "開く" }).click();
check("opening the group lists each point", (await p.locator(".lifelog-points li").count()) === 3);
// 開くと、点を古い順に結んだ線が地図に出る(#422)。最初の点は南西(左下)、最後の点は北東(右上)
const line = ((await p.locator(".kind-track .lifelog-map-line").getAttribute("points")) ?? "").split(" ").map((xy) => xy.split(",").map(Number));
check("opening the group draws a line through the points, oldest first", line.length === 3 && line[0][0] < line[2][0] && line[0][1] > line[2][1], JSON.stringify(line));
const tile = p.locator(".kind-track .lifelog-map-frame img").first();
check("the map tiles come from OpenStreetMap and send only the site, not the page path", ((await tile.getAttribute("src")) ?? "").startsWith("https://tile.openstreetmap.org/") && (await tile.getAttribute("referrerpolicy")) === "strict-origin");
check("the map credits OpenStreetMap", ((await p.locator(".lifelog-map figcaption").textContent()) ?? "").includes("OpenStreetMap"));
check("points a minute apart are joined by a solid line only", (await p.locator(".kind-track .lifelog-map-gap").count()) === 0 && (await p.locator(".lifelog-points .lifelog-gap").count()) === 0);
// 地図を大きく開く(#442): ずらす・拡大縮小できる地図で、同じ線を描く
await p.locator(".kind-track").getByRole("button", { name: "地図を大きく開く", exact: true }).click();
const big = p.locator(".lifelog-big");
await big.locator(".leaflet-container").waitFor({ timeout: 10_000 });
await big.locator("path.lifelog-map-line").waitFor({ timeout: 10_000 }).catch(() => {});
check("the big map opens over the page with the same line", (await big.locator("path.lifelog-map-line").count()) === 1 && (await big.locator("path.lifelog-map-start, path.lifelog-map-end").count()) === 2);
const zoomOf = async () => Math.max(...(await big.locator("img.leaflet-tile").evaluateAll((imgs) => imgs.map((i) => Number(new URL(i.src).pathname.split("/")[1])))));
const bigTile = big.locator("img.leaflet-tile").first();
await bigTile.waitFor({ state: "attached", timeout: 10_000 });
check("the big map's tiles come from OpenStreetMap and send only the site", ((await bigTile.getAttribute("src")) ?? "").startsWith("https://tile.openstreetmap.org/") && (await bigTile.getAttribute("referrerpolicy")) === "strict-origin", (await bigTile.evaluate((i) => i.outerHTML)).slice(0, 120));
const z0 = await zoomOf();
await big.locator(".leaflet-control-zoom-in").click();
await p.waitForTimeout(600);
check("the zoom button zooms in", (await zoomOf()) > z0, `${z0} -> ${await zoomOf()}`);
check("the big map credits OpenStreetMap", ((await big.locator(".leaflet-control-attribution").textContent()) ?? "").includes("OpenStreetMap"));
await p.screenshot({ path: `${SP}/lf442-big.png` });
await big.getByRole("button", { name: "閉じる" }).click();
check("closing returns to the page", (await p.locator(".lifelog-big").count()) === 0);
// 明細は秒まで出し、Google マップの道順で開ける(#423)。歩きの点なので、道順も歩き
check("each point shows its time to the second", (await p.locator(".lifelog-points li").allTextContents()).every((t) => /^\d{2}:\d{2}:\d{2} /.test(t)));
const route = new URL((await p.locator(".kind-track .lifelog-route").getAttribute("href")) ?? "about:blank");
check("the route opens Google Maps from the first to the last point, on foot", route.href.startsWith("https://www.google.com/maps/dir/?api=1") && route.searchParams.get("travelmode") === "walking" && route.searchParams.get("origin") === "35.66000,139.70000" && route.searchParams.get("destination") === "35.66600,139.70800" && route.searchParams.get("waypoints") === "35.66300,139.70400", route.href);
check("the payment shows its amount and card", rows[2].includes("¥1,280") && rows[2].includes("楽天カード"));
check("the web visit from another device is marked", rows[0].includes("別の端末"));
check("the secret in the URL is not kept", !(await p.locator(".lifelog-item.kind-web a").first().getAttribute("href")).includes("token"));
check("the health line and payment total show above", ((await p.locator(".lifelog-health").textContent()) ?? "").includes("8,123歩") && ((await p.locator(".lifelog-spent").textContent()) ?? "").includes("¥1,280"));
await p.screenshot({ path: `${SP}/lf406-day.png`, fullPage: true });

await p.getByRole("button", { name: /^決済 1$/ }).click();
check("the kind filter narrows the list", (await p.locator(".lifelog-item").count()) === 1);
// 「位置」で絞ると、まとまりは開いた状態で出る(#422「位置3になってるが明細が一件しか出ていない」)
await p.getByRole("button", { name: /^位置 4$/ }).click();
await p.locator(".lifelog-points li").first().waitFor({ timeout: 10_000 });
check("filtering to 位置 opens the group and lists each point without pressing 開く", (await p.locator(".lifelog-points li").count()) === 3 && (await p.locator(".kind-track").getByRole("button", { name: "閉じる" }).count()) === 1);
await p.screenshot({ path: `${SP}/lf406-track.png`, fullPage: true });
await p.getByRole("button", { name: /^すべて 7$/ }).click();
check("going back to すべて folds the group again", (await p.locator(".lifelog-points li").count()) === 0);
await p.getByRole("button", { name: "前の日" }).click();
await p.locator(".empty", { hasText: "この日の記録はありません" }).waitFor({ timeout: 10_000 });
check("the day before is empty", (await p.locator(".lifelog-item").count()) === 0);
await p.locator(".lifelog-recent .lifelog-chip").first().click();
await p.locator(".lifelog-item").first().waitFor({ timeout: 10_000 });
check("a recent-day chip goes back to the day with records", (await p.locator(".lifelog-item").count()) === 5);

p.once("dialog", (d) => d.accept());
await p.locator(".lifelog-item.kind-app").getByRole("button", { name: "この記録を消す" }).click();
await p.waitForFunction(() => document.querySelectorAll(".lifelog-item").length === 4, null, { timeout: 10_000 });
check("deleting removes the record", (await p.locator(".lifelog-item").count()) === 4);

// 位置ずれの点は線に入れず、明細に印を付ける(#423)。30秒で 2km 西へずれた点と、その後のふつうの点を足す
const jumped = { type: "Feature", geometry: { type: "Point", coordinates: [139.70 + 3 * 0.004 - 0.025, 35.66 + 3 * 0.003] }, properties: { timestamp: at(7.5), horizontal_accuracy: 29 } };
const more = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` }, body: JSON.stringify({ locations: [jumped, point(7, 3)] }) });
check("two more Overland points are accepted", more.status === 200);
await p.reload();
await p.getByRole("button", { name: /^位置 6$/ }).click();
await p.locator(".lifelog-points li").nth(4).waitFor({ timeout: 10_000 });
const marked = await p.locator(".lifelog-points .lifelog-jump").allTextContents();
check("the jumped point is marked and left out of the line", marked.length === 1 && /位置ずれ\(前の点から30秒で\d\.\dkm\)/.test(marked[0]) && marked[0].includes(hm(7.5).slice(0, 5)), JSON.stringify(marked));
check("the jumped point is the second newest in the list", ((await p.locator(".lifelog-points li").nth(1).getAttribute("class")) ?? "").includes("lifelog-jump"));
check("the line joins only the 4 points that did not jump", ((await p.locator(".kind-track .lifelog-map-line").getAttribute("points")) ?? "").split(" ").length === 4);
check("the map says one point was left out", ((await p.locator(".lifelog-map figcaption").textContent()) ?? "").includes("位置ずれの点1件"));
check("the route skips the jumped point too", (new URL((await p.locator(".kind-track .lifelog-route").getAttribute("href")) ?? "about:blank").searchParams.get("waypoints") ?? "").split("|").length === 2);
await p.screenshot({ path: `${SP}/lf406-jump.png`, fullPage: true });

// 時間が空いても1行のまま。同じ所に15分以上いた所に番号の印を付ける(#429。#425 の30分の区切りはやめた)
const stay = (minAgo) => ({ type: "Feature", geometry: { type: "Point", coordinates: [139.69, 35.65] }, properties: { timestamp: at(minAgo), horizontal_accuracy: 10 } });
const earlier = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` }, body: JSON.stringify({ locations: [stay(60), stay(40)] }) });
check("two earlier points at one place are accepted", earlier.status === 200);
await p.reload();
await p.getByRole("button", { name: /^位置 8$/ }).click();
await p.locator(".lifelog-stays li").first().waitFor({ timeout: 10_000 }).catch(() => {});
const trips = await p.locator(".kind-track .lifelog-main").allTextContents();
check("a gap does not split the day into another row", trips.length === 1 && trips[0].includes("位置の点 7件") && trips[0].includes(`${hm(60)}〜${hm(7)}`), JSON.stringify(trips));
const stays = await p.locator(".lifelog-stays li").allTextContents();
check("the place kept for 20 minutes is listed as a stay", stays.length === 1 && stays[0].includes(`${hm(60)}〜${hm(40)}`) && stays[0].includes("(20分)"), JSON.stringify(stays));
check("the stay has a numbered marker on the map", (await p.locator(".kind-track .lifelog-map-stay").count()) === 1 && ((await p.locator(".kind-track .lifelog-map-stay text").textContent()) ?? "") === "1");
// 点の無い間(#470): 長くいた所から30分後に 1.4km 先の点が来た。そこだけ点線で結び、明細と地図の下に書く
check("the 30-minute gap after the stay is drawn dashed, the rest solid", (await p.locator(".kind-track .lifelog-map-gap").count()) === 1 && (await p.locator(".kind-track .lifelog-map-line").count()) === 2);
const holes = await p.locator(".lifelog-points .lifelog-gap").allTextContents();
check("the point after the gap says how long and how far there were no points", holes.length === 1 && holes[0].startsWith(hm(10)) && /点の無い間\(前の点から30分で1\.\dkm\)。点線で結んだ/.test(holes[0]), JSON.stringify(holes));
check("the caption explains the dashed line", ((await p.locator(".kind-track .lifelog-map figcaption").textContent()) ?? "").includes("点線は点の無い間(1か所)"));
await p.locator(".kind-track").getByRole("button", { name: "地図を大きく開く", exact: true }).click();
await p.locator(".lifelog-big path.lifelog-map-gap").waitFor({ timeout: 10_000 }).catch(() => {});
check("the big map draws the same gap dashed", (await p.locator(".lifelog-big path.lifelog-map-gap").count()) === 1 && (await p.locator(".lifelog-big path.lifelog-map-line").count()) === 2);
await p.locator(".lifelog-big").getByRole("button", { name: "閉じる" }).click();
await p.screenshot({ path: `${SP}/lf406-stay.png`, fullPage: true });

const ai = await ctx.request.fetch(`${B}/api/lifelog`, { headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "claude-code:private" } });
check("AI keys cannot read the lifelog", ai.status() === 403);
check("no horizontal overflow", (await p.evaluate(() => document.documentElement.scrollWidth)) <= 390);
check("no page errors", errors.length === 0, errors.join(" | "));

await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
