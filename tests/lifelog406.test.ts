/** #406 記録庫: ショートカットと Edge の拡張が送る行動の記録を、タスクの台帳と別のファイルに溜め、人間だけが日ごとに見返す */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { getLifelogDb, lifelogDbPath } from "../lib/lifelog/db";
import {
  cleanUrl,
  deleteEvent,
  ingestKey,
  ingestKeyMatches,
  listDay,
  maskDigits,
  parseAt,
  receive,
  recentDays,
  rotateIngestKey,
  type AppData,
  type HealthData,
  type LocationData,
  type PaymentData,
  type WebData,
} from "../lib/lifelog/store";
import { POST as inRoute } from "../app/api/lifelog/in/route";
import { GET as dayRoute } from "../app/api/lifelog/route";
import { GET as daysRoute } from "../app/api/lifelog/days/route";
import { GET as settingsRoute } from "../app/api/lifelog/settings/route";
import { DELETE as deleteRoute } from "../app/api/lifelog/[id]/route";

const NOW = new Date("2031-03-02T03:00:00Z");
const reset = () => getLifelogDb().run(sql`DELETE FROM lifelog_events`);

test("記録はタスクの台帳と別のファイルに置く", () => {
  getDb();
  getLifelogDb();
  assert.equal(lifelogDbPath(), path.join(path.dirname(process.env.DATABASE_PATH!), "lifelog.db"));
  assert.ok(fs.existsSync(lifelogDbPath()));
  const tables = getDb().all<{ name: string }>(sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'lifelog%'`);
  assert.deepEqual(tables, [], "タスクの台帳には記録庫の表を作らない");
});

test("鍵: 一度作れば同じ。作り直すと前の鍵は断る", () => {
  const k = ingestKey();
  assert.ok(k.length >= 30);
  assert.equal(ingestKey(), k);
  const k2 = rotateIngestKey();
  assert.ok(!ingestKeyMatches(k));
  assert.ok(ingestKeyMatches(k2));
  assert.ok(!ingestKeyMatches(""));
  assert.ok(!ingestKeyMatches(null));
});

test("時刻: 時差付きの ISO・時差の無い日本時間・ミリ秒を受ける。先すぎる時刻と形の違う物は断る", () => {
  assert.equal(parseAt("2031-03-02T09:15:00+09:00", NOW), "2031-03-02T00:15:00.000Z");
  assert.equal(parseAt("2031-03-02T00:15:00Z", NOW), "2031-03-02T00:15:00.000Z");
  assert.equal(parseAt("2031-03-02 9:15", NOW), "2031-03-02T00:15:00.000Z", "時差が無ければ日本時間");
  assert.equal(parseAt("2031/03/02 09:15:30", NOW), "2031-03-02T00:15:30.000Z");
  assert.equal(parseAt(Date.parse("2031-03-02T00:15:00Z"), NOW), "2031-03-02T00:15:00.000Z");
  assert.throws(() => parseAt("2031-03-04T00:00:00Z", NOW), /範囲/, "1日より先は断る");
  assert.throws(() => parseAt("1999-12-31T00:00:00Z", NOW), /範囲/);
  assert.throws(() => parseAt("昨日の朝", NOW), /ISO/);
  assert.throws(() => parseAt(undefined, NOW), /ISO/);
});

test("位置・決済・アプリ・健康を1件ずつ受け、日本時間の日ごとに時刻順で返す", () => {
  reset();
  const send = (b: unknown) => receive(b, NOW);
  assert.deepEqual(send({ type: "location", at: "2031-03-02T08:00:00+09:00", lat: "35.6812", lon: 139.7671, place: "東京駅", event: "到着" }), {
    added: 1,
    duplicates: 0,
    skipped: 0,
  });
  send({ type: "payment", at: "2031-03-02T08:30:00+09:00", merchant: "駅のカフェ", amount: "¥1,280", card: "楽天カード" });
  send({ type: "app", at: "2031-03-02T07:50:00+09:00", app: "Safari", action: "opened" });
  send({ type: "health", date: "2031-03-01", steps: 8123.4, distance_km: 5.678, floors: 12 });
  const d = listDay("2031-03-02");
  assert.deepEqual(d.events.map((e) => e.kind), ["app", "location", "payment"], "時刻順");
  assert.deepEqual(d.events[0].data as AppData, { app: "Safari", action: "open" });
  assert.deepEqual(d.events[1].data as LocationData, { lat: 35.6812, lon: 139.7671, place: "東京駅", event: "arrive" });
  assert.deepEqual(d.events[2].data as PaymentData, { merchant: "駅のカフェ", amount: 1280, card: "楽天カード" }, "金額も残す(#406 で人間が選んだ)");
  assert.equal(d.health, null, "健康は送った日付(前日)の側に出る");
  assert.deepEqual(listDay("2031-03-01").health as HealthData, { steps: 8123, distanceKm: 5.68, floors: 12 });
});

test("日本時間で日を区切る(UTC の前の日の夜でも、日本の朝はその日)", () => {
  reset();
  receive({ type: "app", at: "2031-03-01T23:30:00Z", app: "メール", action: "close" }, NOW);
  assert.equal(listDay("2031-03-01").events.length, 0);
  assert.equal(listDay("2031-03-02").events.length, 1);
});

test("送り直しは1回だけ残す。健康は同じ日を送り直すと書き換える", () => {
  reset();
  const ev = { type: "app", at: "2031-03-02T09:00:00+09:00", app: "LINE", action: "open" };
  receive(ev, NOW);
  assert.deepEqual(receive(ev, NOW), { added: 0, duplicates: 1, skipped: 0 });
  receive({ type: "health", date: "2031-03-01", steps: 100 }, NOW);
  receive({ type: "health", date: "2031-03-01", steps: 9000, floors: 3 }, NOW);
  assert.deepEqual(listDay("2031-03-01").health, { steps: 9000, floors: 3 });
  assert.equal(getLifelogDb().get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM lifelog_events WHERE kind = 'health'`)!.n, 1);
});

test("閲覧: まとめて受け、http(s) でない物は捨てる。URL の鍵らしい値と # は残さない", () => {
  reset();
  const r = receive(
    {
      events: [
        { type: "web", at: Date.parse("2031-03-02T01:00:00Z"), url: "https://www.bing.com/search?q=柿&code=XYZ&token=abc#frag", title: "柿 - 検索", local: false },
        { type: "web", at: Date.parse("2031-03-02T01:01:00Z"), url: "edge://settings" },
        { type: "web", at: Date.parse("2031-03-02T01:02:00Z"), url: "https://user:pw@example.com/reset?Password=1&page=2" },
      ],
    },
    NOW
  );
  assert.deepEqual(r, { added: 2, duplicates: 0, skipped: 1 });
  const web = listDay("2031-03-02").events.map((e) => e.data as WebData);
  assert.equal(web[0].url, `https://www.bing.com/search?q=${encodeURIComponent("柿")}`);
  assert.equal(web[0].local, false);
  assert.equal(web[1].url, "https://example.com/reset?page=2");
  assert.equal(cleanUrl("javascript:alert(1)"), null);
  assert.equal(cleanUrl("not a url"), null);
});

test("カードの番号は残さない。8桁以上の数字は下4桁だけにする", () => {
  assert.equal(maskDigits("VISA 4980 1234 5678 9012"), "VISA ****9012");
  assert.equal(maskDigits("楽天カード"), "楽天カード");
  assert.equal(maskDigits("店舗 123"), "店舗 123", "短い数字はそのまま");
  reset();
  receive({ type: "payment", at: "2031-03-02T10:00:00+09:00", merchant: "店", amount: 500, card: "4980123456789012" }, NOW);
  assert.equal((listDay("2031-03-02").events[0].data as PaymentData).card, "****9012");
});

test("受けない物: 種類が無い・位置が数でない・アプリの開閉が無い・店名が無い。まとめた送りは1件でも違えば全部断る", () => {
  reset();
  assert.throws(() => receive({ type: "photo", at: "2031-03-02T10:00:00Z" }, NOW), /type/);
  assert.throws(() => receive(null, NOW), /オブジェクト/);
  assert.throws(() => receive({ type: "location", at: "2031-03-02T10:00:00Z", lat: "北", lon: 1 }, NOW), /lat/);
  assert.throws(() => receive({ type: "location", at: "2031-03-02T10:00:00Z", lat: 91, lon: 1 }, NOW), /lat/);
  assert.throws(() => receive({ type: "app", at: "2031-03-02T10:00:00Z", app: "X", action: "swipe" }, NOW), /action/);
  // 店名が空の決済は受ける(#439)。文字でない店名は断る
  assert.throws(() => receive({ type: "payment", at: "2031-03-02T10:00:00Z", merchant: 7 }, NOW), /店名/);
  assert.throws(() => receive({ type: "health", date: "2031-02-30" }, NOW), /date/);
  assert.throws(
    () =>
      receive(
        {
          events: [
            { type: "app", at: "2031-03-02T10:00:00Z", app: "A", action: "open" },
            { type: "app", at: "2031-03-02T10:01:00Z", app: "B" },
          ],
        },
        NOW
      ),
    /2件目/
  );
  assert.equal(listDay("2031-03-02").events.length, 0, "1件目も残さない");
  assert.throws(() => receive({ events: Array.from({ length: 1001 }, () => ({})) }, NOW), /1000件まで/);
  assert.throws(() => listDay("3/2"), /YYYY-MM-DD/);
});

test("記録のある日を新しい順に、種類ごとの件数と返す。消すと消える", () => {
  reset();
  receive({ type: "app", at: "2031-03-01T10:00:00+09:00", app: "A", action: "open" }, NOW);
  receive({ type: "app", at: "2031-03-02T10:00:00+09:00", app: "A", action: "open" }, NOW);
  receive({ type: "app", at: "2031-03-02T10:05:00+09:00", app: "A", action: "close" }, NOW);
  receive({ type: "payment", at: "2031-03-02T11:00:00+09:00", merchant: "店", amount: 100 }, NOW);
  assert.deepEqual(recentDays(), [
    { day: "2031-03-02", counts: { app: 2, payment: 1 } },
    { day: "2031-03-01", counts: { app: 1 } },
  ]);
  const id = listDay("2031-03-01").events[0].id;
  assert.ok(deleteEvent(id));
  assert.ok(!deleteEvent(id));
  assert.deepEqual(recentDays().map((d) => d.day), ["2031-03-02"]);
});

test("口: 受け口は鍵の見出しで確かめる。読む口は人間だけ", async () => {
  reset();
  const key = ingestKey();
  const post = (k: string | null, body: string) =>
    inRoute(new NextRequest("http://localhost/api/lifelog/in", { method: "POST", headers: { "content-type": "application/json", ...(k ? { "x-lifelog-key": k } : {}) }, body }));
  assert.equal((await post(null, "{}")).status, 401);
  assert.equal((await post("wrong", "{}")).status, 401);
  assert.equal((await post(key, "{not json")).status, 400);
  assert.equal((await post(key, JSON.stringify({ type: "x" }))).status, 400);
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
  const ok = await post(key, JSON.stringify({ type: "app", at: new Date().toISOString(), app: "口", action: "open" }));
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { result: "ok", added: 1, duplicates: 0, skipped: 0 });

  const req = (url: string, headers: Record<string, string> = {}, method = "GET") => new NextRequest(`http://localhost${url}`, { method, headers });
  const day = (await (await dayRoute(req("/api/lifelog"))).json()) as { day: string; events: { id: number }[] };
  assert.equal(day.day, today, "day が無ければ今日(日本時間)");
  assert.equal(day.events.length, 1);
  assert.equal((await dayRoute(req("/api/lifelog?day=bad"))).status, 400);
  assert.equal(((await (await daysRoute(req("/api/lifelog/days"))).json()) as { days: unknown[] }).days.length, 1);
  assert.equal(((await (await settingsRoute(req("/api/lifelog/settings"))).json()) as { key: string }).key, key);
  process.env.API_TOKEN = "lf-406";
  try {
    const ai = { authorization: "Bearer lf-406", "x-actor-id": "claude-code:private" };
    assert.equal((await dayRoute(req("/api/lifelog", ai))).status, 403, "AIの鍵では読めない");
    assert.equal((await daysRoute(req("/api/lifelog/days", ai))).status, 403);
    assert.equal((await settingsRoute(req("/api/lifelog/settings", ai))).status, 403, "鍵は人間の画面にだけ出す");
    const params = { params: Promise.resolve({ id: String(day.events[0].id) }) };
    assert.equal((await deleteRoute(req(`/api/lifelog/${day.events[0].id}`, ai, "DELETE"), params)).status, 403);
  } finally {
    delete process.env.API_TOKEN;
  }
  const params = { params: Promise.resolve({ id: String(day.events[0].id) }) };
  assert.equal((await deleteRoute(req(`/api/lifelog/${day.events[0].id}`, {}, "DELETE"), params)).status, 200);
  assert.equal((await deleteRoute(req(`/api/lifelog/${day.events[0].id}`, {}, "DELETE"), params)).status, 404);
});

// ---- Overland(位置記録アプリ。事業AIの追記、2026-10-31) ----

const feature = (lon: unknown, lat: unknown, props: Record<string, unknown>) => ({
  type: "Feature",
  geometry: { type: "Point", coordinates: [lon, lat] },
  properties: props,
});

test("Overland: locations の点を位置として受ける。旅の区切りと形の違う点は捨て、ほかは残す", () => {
  reset();
  const r = receive(
    {
      locations: [
        feature(139.7671, 35.6812, { timestamp: "2031-03-02T08:00:00+0900", horizontal_accuracy: 12.4, speed: 1.27, motion: ["walking", "bogus"], wifi: "家のWi-Fi", device_id: "iphone" }),
        feature(139.7672, 35.6813, { timestamp: "2031-03-02T08:05:00+0900" }),
        feature("東", 35, { timestamp: "2031-03-02T08:06:00+0900" }),
        feature(139.7, 35.6, { type: "trip", timestamp: "2031-03-02T08:07:00+0900", distance: 1200 }),
        { type: "Feature", geometry: { type: "LineString", coordinates: [] }, properties: {} },
      ],
      current: feature(139.8, 35.7, { timestamp: "2031-03-02T08:10:00+0900" }),
    },
    NOW
  );
  assert.deepEqual(r, { added: 2, duplicates: 0, skipped: 3 }, "形の違う点で全部を断らない(断ると Overland が送り直し続ける)");
  const pts = listDay("2031-03-02").events.map((e) => e.data as LocationData);
  assert.deepEqual(pts[0], { lat: 35.6812, lon: 139.7671, accuracy: 12, speed: 1.3, motion: ["walking"] }, "Wi-Fi の名前や端末の ID は残さない");
  assert.deepEqual(pts[1], { lat: 35.6813, lon: 139.7672 });
  assert.equal(listDay("2031-03-02").events[0].at, "2031-03-01T23:00:00.000Z", "時差の書き方 +0900 を読む");
});

test("Overland: 鍵は Bearer でも受け、result: ok を返す。http の送りと、ほかの口での鍵は断る", async () => {
  reset();
  const key = ingestKey();
  const body = JSON.stringify({ locations: [feature(139.7, 35.6, { timestamp: new Date().toISOString() })] });
  const post = (headers: Record<string, string>) =>
    inRoute(new NextRequest("http://localhost/api/lifelog/in", { method: "POST", headers: { "content-type": "application/json", ...headers }, body }));
  const ok = await post({ authorization: `Bearer ${key}`, "x-forwarded-proto": "https" });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { result: "ok", added: 1, duplicates: 0, skipped: 0 });
  assert.equal((await post({ authorization: "Bearer wrong" })).status, 401);
  // fly の上では、proxy が付ける x-forwarded-proto が https の送りだけを受ける
  process.env.FLY_APP_NAME = "sumiyoshi-todo";
  try {
    const plain = await post({ authorization: `Bearer ${key}`, "x-forwarded-proto": "http" });
    assert.equal(plain.status, 403, "平文の送りは受けない");
    assert.match(((await plain.json()) as { error: string }).error, /https/);
    assert.equal((await post({ authorization: `Bearer ${key}` })).status, 403, "proxy を通らない送りも受けない");
    assert.equal((await post({ authorization: `Bearer ${key}`, "x-forwarded-proto": "https" })).status, 200);
  } finally {
    delete process.env.FLY_APP_NAME;
  }
  // 記録庫の鍵は受け口専用。読む口に Bearer で出しても通らない
  process.env.APP_PASSWORD = "pw-406";
  try {
    const read = await dayRoute(new NextRequest("http://localhost/api/lifelog", { headers: { authorization: `Bearer ${key}` } }));
    assert.equal(read.status, 401);
  } finally {
    delete process.env.APP_PASSWORD;
  }
});

// ---- 設定の手順と拡張のダウンロード(#406 の差し戻し「設定手順はどこに?」) ----

import { GET as extensionRoute } from "../app/api/lifelog/extension/route";
import { zipStored } from "../lib/zip";

/** ZIP の中央の目録から、名前と中身を読む(圧縮しない ZIP だけ) */
function unzipStored(buf: Buffer): Map<string, Buffer> {
  const end = buf.length - 22;
  assert.equal(buf.readUInt32LE(end), 0x06054b50, "末尾の目録がある");
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  const out = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    const localNameLen = buf.readUInt16LE(local + 26);
    out.set(name, buf.subarray(local + 30 + localNameLen, local + 30 + localNameLen + size));
    p += 46 + nameLen;
  }
  return out;
}

test("ZIP: 名前と中身をそのまま入れる(日本語の名前も)", () => {
  const files = unzipStored(zipStored([{ name: "a/1.txt", data: Buffer.from("いち") }, { name: "a/日本.json", data: Buffer.from("{}") }]));
  assert.deepEqual([...files.keys()], ["a/1.txt", "a/日本.json"]);
  assert.equal(files.get("a/1.txt")!.toString(), "いち");
});

test("拡張のダウンロード: edge-lifelog のフォルダに拡張の4つのファイルが入る。人間だけ", async () => {
  const r = await extensionRoute(new NextRequest("http://localhost/api/lifelog/extension"));
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("content-type"), "application/zip");
  const files = unzipStored(Buffer.from(await r.arrayBuffer()));
  assert.deepEqual([...files.keys()], ["edge-lifelog/background.js", "edge-lifelog/manifest.json", "edge-lifelog/options.html", "edge-lifelog/options.js"]);
  const manifest = JSON.parse(files.get("edge-lifelog/manifest.json")!.toString()) as { manifest_version: number; permissions: string[] };
  assert.equal(manifest.manifest_version, 3);
  assert.ok(manifest.permissions.includes("history"));
  process.env.API_TOKEN = "lf-406z";
  try {
    const ai = await extensionRoute(new NextRequest("http://localhost/api/lifelog/extension", { headers: { authorization: "Bearer lf-406z", "x-actor-id": "claude-code:private" } }));
    assert.equal(ai.status, 403);
  } finally {
    delete process.env.API_TOKEN;
  }
});

// ---- 受け口の様子(#406 の差し戻し「2通目以降が来ない」) ----

import { intakeStatus, receiveWithReason } from "../lib/lifelog/store";

test("受け口の様子: 受けた送りは時刻と数、断った送りは時刻と理由だけを残し、設定の口で人間にだけ返す", async () => {
  reset();
  getLifelogDb().run(sql`DELETE FROM lifelog_meta WHERE key IN ('last_ok', 'last_refused')`);
  assert.deepEqual(intakeStatus(), { lastOk: null, lastRefused: null });
  const key = ingestKey();
  const post = (headers: Record<string, string>, body: string) =>
    inRoute(new NextRequest("http://localhost/api/lifelog/in", { method: "POST", headers: { "content-type": "application/json", ...headers }, body }));
  const at = new Date().toISOString();
  const points = JSON.stringify({ locations: [feature(139.7, 35.6, { timestamp: at }), feature("x", 35.6, { timestamp: at }), { properties: { type: "trip" } }] });
  assert.equal((await post({ authorization: `Bearer ${key}` }, points)).status, 200);
  const ok = intakeStatus().lastOk!;
  assert.deepEqual({ added: ok.added, duplicates: ok.duplicates, skipped: ok.skipped }, { added: 1, duplicates: 0, skipped: 2 });
  assert.match(ok.skipReason!, /lat・lon/, "捨てた理由は、旅の区切りより形の違いを先に出す");
  assert.ok(Date.now() - Date.parse(ok.at) < 60_000);
  assert.equal(intakeStatus().lastRefused, null, "受けただけでは断った記録は付かない");

  // 断った送りは、理由を見分けられる。送りの中身(位置・鍵)は残さない
  assert.equal((await post({ authorization: "Bearer wrong-key" }, points)).status, 401);
  assert.deepEqual({ status: intakeStatus().lastRefused!.status, reason: intakeStatus().lastRefused!.reason }, { status: 401, reason: "鍵が違う" });
  assert.equal((await post({ "x-lifelog-key": key }, "{not json")).status, 400);
  assert.equal(intakeStatus().lastRefused!.reason, "JSON が読めない");
  assert.equal((await post({ "x-lifelog-key": key }, JSON.stringify({ type: "x" }))).status, 400);
  assert.match(intakeStatus().lastRefused!.reason, /^type は/);
  process.env.FLY_APP_NAME = "sumiyoshi-todo";
  try {
    assert.equal((await post({ "x-lifelog-key": key, "x-forwarded-proto": "http" }, points)).status, 403);
  } finally {
    delete process.env.FLY_APP_NAME;
  }
  assert.deepEqual({ status: intakeStatus().lastRefused!.status, reason: intakeStatus().lastRefused!.reason }, { status: 403, reason: "http で届いた" });
  const stored = getLifelogDb().all<{ value: string }>(sql`SELECT value FROM lifelog_meta WHERE key IN ('last_ok', 'last_refused')`);
  for (const r of stored) {
    assert.doesNotMatch(r.value, /139\.7|35\.6|wrong-key/, "位置や鍵は残さない");
    assert.ok(!r.value.includes(key));
  }
  assert.equal(intakeStatus().lastOk!.added, 1, "断った送りで、最後に受けた送りは消えない");

  const settings = (await (await settingsRoute(new NextRequest("http://localhost/api/lifelog/settings"))).json()) as { intake: ReturnType<typeof intakeStatus> };
  assert.equal(settings.intake.lastOk!.skipped, 2);
  assert.equal(settings.intake.lastRefused!.status, 403);
  process.env.API_TOKEN = "lf-406i";
  try {
    const ai = await settingsRoute(new NextRequest("http://localhost/api/lifelog/settings", { headers: { authorization: "Bearer lf-406i", "x-actor-id": "claude-code:private" } }));
    assert.equal(ai.status, 403, "受け口の様子もAIの鍵では読めない");
  } finally {
    delete process.env.API_TOKEN;
  }
});

test("捨てた理由: 旅の区切りだけなら旅の区切り、http(s) でない閲覧はその旨。捨てなければ理由は無い", () => {
  reset();
  const at = "2031-03-02T08:00:00Z";
  assert.deepEqual(receiveWithReason({ locations: [feature(139.7, 35.6, { type: "trip", timestamp: at })] }, NOW), { result: { added: 0, duplicates: 0, skipped: 1 }, skipReason: "旅の区切り" });
  assert.equal(receiveWithReason({ locations: [{ type: "Feature", geometry: { type: "LineString" }, properties: {} }] }, NOW).skipReason, "点の形が違う");
  assert.equal(
    receiveWithReason({ locations: [feature(139.7, 35.6, { type: "trip", timestamp: at }), feature("x", 35.6, { timestamp: at })] }, NOW).skipReason,
    "位置の lat・lon は数で送ってください",
    "旅の区切りが先に来ても、形の違いを隠さない"
  );
  assert.equal(receiveWithReason({ locations: [feature(139.7, 35.6, { timestamp: "2099-01-01T00:00:00Z" })] }, NOW).skipReason, "at の時刻が範囲の外です");
  assert.equal(receiveWithReason({ events: [{ type: "web", at, url: "edge://settings" }] }, NOW).skipReason, "http(s) でない URL");
  assert.deepEqual(receiveWithReason({ locations: [feature(139.7, 35.6, { timestamp: at })] }, NOW), { result: { added: 1, duplicates: 0, skipped: 0 }, skipReason: null });
  // Overland の時刻は strftime の %Y-%m-%dT%H:%M:%SZ(UTC)。この形を受ける
  assert.equal(receive({ locations: [feature(139.71, 35.61, { timestamp: "2031-03-02T05:41:12Z" })] }, NOW).added, 1);
});
