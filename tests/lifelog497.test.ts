/**
 * #497 記録庫: 睡眠の目安・気分・天気。睡眠は触った記録の空きから出し、気分は1日1回押す。天気は約10kmに丸めた位置で聞く。
 * 気分は人間の画面だけに出し、AIの読む口(lifelog_week)には渡さない。位置・時刻・気分はすべて作り物
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { getLifelogDb } from "../lib/lifelog/db";
import { listDay, receive, setMood } from "../lib/lifelog/store";
import { aiWeekSummary, buildWeek, getWeeklySettings, saveWeeklySettings, sleepOf, weekSummary, type WeekInput } from "../lib/lifelog/week";
import { cellOf, FINAL_AFTER_DAYS, mainCell, readWeather, refreshWeather, weatherUrl } from "../lib/lifelog/weather";
import { weatherLabel, type WeeklySettings } from "../lib/lifelog/model";
import { PUT as moodRoute } from "../app/api/lifelog/mood/route";
import { GET as weekRoute } from "../app/api/lifelog/week/route";

const reset = () => {
  const db = getLifelogDb();
  db.run(sql`DELETE FROM lifelog_events`);
  db.run(sql`DELETE FROM lifelog_meta`);
  db.run(sql`DELETE FROM lifelog_weather`);
};
const jst = (s: string) => Date.parse(`${s}+09:00`);
const SETTINGS: WeeklySettings = { places: [], sideJob: { hosts: [], apps: [] }, aiRead: true, weather: false, voiceShare: true };
const input = (over: Partial<WeekInput>): WeekInput => ({
  weekStart: "2031-07-07",
  now: jst("2031-07-09T12:00:00"),
  settings: SETTINGS,
  points: [],
  web: [],
  apps: [],
  health: {},
  ...over,
});

test("睡眠の目安: 前の日の18時〜その日の14時で、一番長い3〜16時間の空き", () => {
  const t = (s: string) => jst(s);
  assert.deepEqual(sleepOf([t("2031-07-07T22:10:00"), t("2031-07-07T23:30:00"), t("2031-07-08T06:45:00"), t("2031-07-08T07:00:00")], "2031-07-08"), {
    bed: "23:30",
    wake: "06:45",
    min: 435,
  });
  assert.deepEqual(sleepOf([t("2031-07-08T00:50:00"), t("2031-07-08T03:10:00"), t("2031-07-08T03:20:00"), t("2031-07-08T08:05:00")], "2031-07-08"), {
    bed: "03:20",
    wake: "08:05",
    min: 285,
  }, "夜中に起きた時は、長い方の空き");
  assert.deepEqual(sleepOf([t("2031-07-07T21:00:00"), t("2031-07-08T00:30:00"), t("2031-07-08T00:40:00"), t("2031-07-08T07:00:00")], "2031-07-08"), {
    bed: "00:40",
    wake: "07:00",
    min: 380,
  }, "3時間を超える空きが2つあれば、長い方");
  assert.equal(sleepOf([t("2031-07-08T01:00:00"), t("2031-07-08T03:59:00")], "2031-07-08"), null, "3時間に届かない空きは睡眠にしない");
  assert.deepEqual(sleepOf([t("2031-07-08T01:00:00"), t("2031-07-08T04:00:00")], "2031-07-08")?.min, 180, "ちょうど3時間は睡眠");
  assert.equal(sleepOf([t("2031-07-07T18:00:00"), t("2031-07-08T10:01:00")], "2031-07-08"), null, "16時間を超える空きは記録の抜け");
  assert.equal(sleepOf([t("2031-07-07T18:00:00"), t("2031-07-08T10:00:00")], "2031-07-08")?.min, 960, "ちょうど16時間は睡眠");
  assert.equal(sleepOf([t("2031-07-07T17:59:00"), t("2031-07-08T06:00:00")], "2031-07-08"), null, "18時より前に寝た記録は窓の外");
  assert.equal(sleepOf([t("2031-07-07T23:00:00"), t("2031-07-08T14:01:00")], "2031-07-08"), null, "14時より後に起きた記録は窓の外");
  assert.equal(sleepOf([t("2031-07-08T07:00:00"), t("2031-07-07T23:00:00")], "2031-07-08")?.bed, "23:00", "時刻の順に並べ直す");
  assert.equal(sleepOf([], "2031-07-08"), null);
  assert.equal(sleepOf([t("2031-07-07T23:05:00"), t("2031-07-08T00:00:00"), t("2031-07-08T09:00:00")], "2031-07-08")?.bed, "00:00", "0時は 00:00 と書く");
});

test("週の集計: 睡眠・気分・天気を日ごとに出し、値のある日で平均する。先の日は出さない", () => {
  const w = buildWeek(
    input({
      touches: [jst("2031-07-06T23:00:00"), jst("2031-07-07T07:00:00"), jst("2031-07-07T22:00:00"), jst("2031-07-08T07:00:00"), jst("2031-07-09T23:00:00"), jst("2031-07-10T07:00:00")],
      moods: { "2031-07-07": 4, "2031-07-08": 2, "2031-07-12": 5 },
      weather: { "2031-07-07": { code: 61, label: "雨", tmax: 20, tmin: 15, precipMm: 3.2 } },
    }),
  );
  assert.deepEqual(w.days[0].sleep, { bed: "23:00", wake: "07:00", min: 480 }, "月曜の朝は、日曜の夜からの空き");
  assert.equal(w.days[1].sleep?.min, 540);
  assert.equal(w.days[3].sleep, null, "先の日(木曜)は出さない");
  assert.deepEqual(w.days.map((d) => d.mood), [4, 2, null, null, null, null, null], "先の日の気分は出さない");
  assert.equal(w.days[0].weather?.label, "雨");
  assert.equal(w.days[1].weather, null);
  assert.equal(w.average.sleepMin, 510);
  assert.equal(w.average.mood, 3);
  assert.deepEqual([w.averageOver.sleep, w.averageOver.mood], [2, 2]);
  const none = buildWeek(input({}));
  assert.deepEqual([none.average.sleepMin, none.average.mood, none.averageOver.sleep, none.averageOver.mood], [null, null, 0, 0]);
  assert.equal(buildWeek(input({ moods: { "2031-07-07": 4, "2031-07-08": 5 } })).average.mood, 4.5, "小数1桁");
});

test("気分を受ける: 1〜5 を1日1件。同じ日に送り直すと書き換え、1日の記録の一覧には混ぜない", () => {
  reset();
  const now = new Date(jst("2031-07-08T21:00:00"));
  assert.deepEqual(receive({ type: "mood", score: "4" }, now), { added: 1, duplicates: 0, skipped: 0 }, "ショートカットのメニューは文字で送る");
  receive({ type: "mood", score: 2, at: "2031-07-08T22:00:00+09:00" }, now);
  receive({ type: "app", at: "2031-07-08T20:00:00+09:00", app: "仮", action: "open" }, now);
  const d = listDay("2031-07-08");
  assert.equal(d.mood, 2, "書き換えた値");
  assert.deepEqual(d.events.map((e) => e.kind), ["app"], "気分は一覧に混ぜない");
  assert.equal(getLifelogDb().all(sql`SELECT id FROM lifelog_events WHERE kind = 'mood'`).length, 1);
  for (const bad of [0, 6, 3.5, "x", null]) assert.throws(() => receive({ type: "mood", score: bad }, now), /1〜5/, String(bad));
  assert.equal(receive({ type: "mood", score: "５" }, now).added, 1, "全角の数字も読む");
  assert.equal(listDay("2031-07-07").mood, null);
});

test("画面から気分を押す: 今日は押した時刻、前の日は21時。先の日は断り、null で消す", () => {
  reset();
  const now = new Date(jst("2031-07-08T09:30:00"));
  assert.equal(setMood("2031-07-08", 5, now), 5);
  assert.equal(setMood("2031-07-06", "3", now), 3);
  const rows = getLifelogDb().all<{ day: string; at: string }>(sql`SELECT day, at FROM lifelog_events WHERE kind = 'mood' ORDER BY day`);
  assert.deepEqual(rows, [
    { day: "2031-07-06", at: "2031-07-06T12:00:00.000Z" },
    { day: "2031-07-08", at: "2031-07-08T00:30:00.000Z" },
  ]);
  assert.throws(() => setMood("2031-07-09", 3, now), /先の日/);
  assert.throws(() => setMood("2031-7-8", 3, now), /YYYY-MM-DD/);
  assert.throws(() => setMood("2031-07-08", 9, now), /1〜5/);
  assert.equal(setMood("2031-07-08", null, now), null);
  assert.equal(listDay("2031-07-08").mood, null);
  assert.equal(listDay("2031-07-06").mood, 3, "ほかの日は残す");
});

test("週の集計を読む: 気分と前の日の夜からの睡眠を出す。AIの読む口には気分を渡さない", () => {
  reset();
  saveWeeklySettings({ aiRead: true, weather: false });
  const now = new Date(jst("2031-07-08T12:00:00"));
  receive({ events: [
    { type: "web", at: "2031-07-06T23:40:00+09:00", url: "https://example.com/" },
    { type: "app", at: "2031-07-07T06:10:00+09:00", app: "仮", action: "open" },
  ] }, now);
  setMood("2031-07-07", 4, now);
  const w = weekSummary("2031-07-07", now);
  assert.deepEqual(w.days[0].sleep, { bed: "23:40", wake: "06:10", min: 390 }, "日曜の夜の閲覧から数える");
  assert.equal(w.days[0].mood, 4);
  const ai = aiWeekSummary("2031-07-07", now);
  assert.ok(!JSON.stringify(ai).includes("mood"), "AIには気分の欄ごと渡さない");
  assert.deepEqual(ai.days[0].sleep, w.days[0].sleep, "睡眠の目安は渡す");
});

test("天気の位置: 約10kmに丸め、その日一番多くいた所。細かい位置は URL に入れない", () => {
  assert.deepEqual(cellOf({ lat: 35.6581, lon: 139.7017 }), { lat: 35.7, lon: 139.7 });
  assert.deepEqual(cellOf({ lat: -33.86, lon: 151.21 }), { lat: -33.9, lon: 151.2 });
  assert.deepEqual(mainCell([{ lat: 35.01, lon: 139.0 }, { lat: 35.52, lon: 139.0 }, { lat: 35.48, lon: 139.04 }]), { lat: 35.5, lon: 139.0 });
  assert.deepEqual(mainCell([{ lat: 35.01, lon: 139.0 }, { lat: 35.52, lon: 139.0 }]), { lat: 35.0, lon: 139.0 }, "同じ数なら先に出た方");
  assert.equal(mainCell([]), null);
  const url = weatherUrl({ lat: 35.7, lon: 139.7 }, "2031-07-07", "2031-07-08", "2031-07-09");
  assert.ok(url.startsWith("https://api.open-meteo.com/v1/forecast?"), "90日以内は予報の口");
  assert.match(url, /latitude=35\.7&longitude=139\.7&/);
  assert.match(url, /start_date=2031-07-07&end_date=2031-07-08/);
  assert.ok(weatherUrl({ lat: 35, lon: 139 }, "2031-04-09", "2031-04-09", "2031-07-09").includes("archive-api.open-meteo.com"), "90日より前は過去の口");
  assert.ok(weatherUrl({ lat: 35, lon: 139 }, "2031-04-10", "2031-04-10", "2031-07-09").includes("api.open-meteo.com/v1/forecast"), "ちょうど90日前は予報の口");
  assert.match(weatherUrl({ lat: 35, lon: 139 }, "2031-04-10", "2031-04-10", "2031-07-09"), /latitude=35\.0&longitude=139\.0&/, "小数1桁で書く");
  assert.deepEqual([0, 1, 2, 3, 45, 53, 63, 75, 81, 85, 96, 4].map(weatherLabel), ["快晴", "晴れ", "晴れ時々曇り", "曇り", "霧", "霧雨", "雨", "雪", "にわか雨", "にわか雪", "雷雨", "不明"]);
});

test("天気を聞く: 足りない日だけ聞き、確定した日と3時間以内に聞いた日は聞き直さない。失敗しても投げない", async () => {
  reset();
  const now = new Date(jst("2031-07-09T12:00:00"));
  receive({ events: [
    { type: "location", at: "2031-07-06T08:00:00+09:00", lat: 35.6581, lon: 139.7017 },
    { type: "location", at: "2031-07-08T08:00:00+09:00", lat: 34.6937, lon: 135.5023 },
  ] }, now);
  const calls: string[] = [];
  const fake = (async (url: string | URL | Request) => {
    calls.push(String(url));
    const u = new URL(String(url));
    const start = u.searchParams.get("start_date")!;
    const end = u.searchParams.get("end_date")!;
    const time: string[] = [];
    for (let d = start; d <= end; d = new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)) time.push(d);
    return new Response(JSON.stringify({ daily: { time, weather_code: time.map(() => 61), temperature_2m_max: time.map(() => 21.4), temperature_2m_min: time.map(() => 15), precipitation_sum: time.map(() => 2.5) } }), { status: 200 });
  }) as typeof fetch;
  const days = ["2031-07-06", "2031-07-07", "2031-07-08", "2031-07-09", "2031-07-10"];
  const r = await refreshWeather(days, now, fake);
  assert.deepEqual(r, { saved: 4, failed: 0 }, "先の日(10日)は聞かない");
  assert.equal(calls.length, 2, "丸めた位置ごとに1回");
  assert.ok(calls.every((c) => !c.includes("35.658") && !c.includes("139.70") && !c.includes("34.69")), "細かい位置は送らない");
  assert.ok(calls.some((c) => c.includes("latitude=35.7&longitude=139.7") && c.includes("start_date=2031-07-06&end_date=2031-07-07")), "7日は点が無いので前の日の位置");
  assert.ok(calls.some((c) => c.includes("latitude=34.7&longitude=135.5") && c.includes("start_date=2031-07-08&end_date=2031-07-09")));
  assert.deepEqual(readWeather(days)["2031-07-06"], { code: 61, label: "雨", tmax: 21.4, tmin: 15, precipMm: 2.5 });
  assert.equal(Object.keys(readWeather(days)).length, 4);
  const finals = getLifelogDb().all<{ day: string; final: number }>(sql`SELECT day, final FROM lifelog_weather ORDER BY day`);
  assert.deepEqual(finals.map((f) => f.final), [1, 1, 0, 0], `${FINAL_AFTER_DAYS}日より前は確定`);
  calls.length = 0;
  await refreshWeather(days, new Date(now.getTime() + 60 * 60_000), fake);
  assert.equal(calls.length, 0, "3時間以内は聞き直さない");
  await refreshWeather(days, new Date(now.getTime() + 181 * 60_000), fake);
  assert.equal(calls.length, 1, "3時間を過ぎたら、確定していない日だけ聞き直す");
  assert.ok(calls[0].includes("start_date=2031-07-08&end_date=2031-07-09"));
  // 失敗
  getLifelogDb().run(sql`DELETE FROM lifelog_weather`);
  const down = (async () => {
    throw new Error("down");
  }) as typeof fetch;
  assert.deepEqual(await refreshWeather(days, now, down), { saved: 0, failed: 2 });
  const refused = (async () => new Response(JSON.stringify({ error: true, reason: "limit" }), { status: 429 })) as typeof fetch;
  assert.deepEqual(await refreshWeather(days, now, refused), { saved: 0, failed: 2 });
  const broken = (async () => new Response(JSON.stringify({ daily: { time: ["2031-07-06"], weather_code: ["x"] } }), { status: 200 })) as typeof fetch;
  assert.deepEqual(await refreshWeather(days, now, broken), { saved: 0, failed: 0 }, "番号の読めない日は残さない");
  assert.deepEqual(readWeather(days), {});
  const extra = (async () =>
    new Response(JSON.stringify({ daily: { time: ["2031-07-01", "2031-07-06"], weather_code: [0, 3], temperature_2m_max: [1, 2], temperature_2m_min: [0, 1], precipitation_sum: [0, 0] } }), { status: 200 })) as typeof fetch;
  await refreshWeather(["2031-07-06"], now, extra);
  assert.deepEqual(Object.keys(readWeather(["2031-07-01", "2031-07-06"])), ["2031-07-06"], "頼んでいない日の天気は残さない");
  reset();
  assert.deepEqual(await refreshWeather(days, now, fake), { saved: 0, failed: 0 }, "位置の記録が無ければ聞かない");
});

test("口: 気分は人間の画面だけが押せる。週の集計は、天気を聞く設定の時だけ聞く", async () => {
  reset();
  const req = (url: string, init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) =>
    new NextRequest(`http://localhost${url}`, {
      method: init.method ?? "GET",
      headers: { "content-type": "application/json", ...(init.headers ?? {}) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
  const ok = await moodRoute(req("/api/lifelog/mood", { method: "PUT", body: { day: today, score: 4 } }));
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { mood: 4 });
  assert.equal((await moodRoute(req("/api/lifelog/mood", { method: "PUT", body: { day: today, score: 7 } }))).status, 400);
  const cleared = await moodRoute(req("/api/lifelog/mood", { method: "PUT", body: { day: today } }));
  assert.deepEqual(await cleared.json(), { mood: null }, "score が無ければ消す");
  process.env.API_TOKEN = "lf-497";
  try {
    const ai = { authorization: "Bearer lf-497", "x-actor-id": "claude-code:private" };
    assert.equal((await moodRoute(req("/api/lifelog/mood", { method: "PUT", headers: ai, body: { day: today, score: 3 } }))).status, 403, "AIの鍵では押せない");
  } finally {
    delete process.env.API_TOKEN;
  }
  assert.equal(listDay(today).mood, null);

  // 週の集計の口: 天気を聞く設定なら聞き、止めていれば聞かない
  receive({ type: "location", at: new Date().toISOString(), lat: 35.0, lon: 139.0 });
  const real = globalThis.fetch;
  let asked = 0;
  globalThis.fetch = (async () => {
    asked++;
    return new Response(JSON.stringify({ daily: { time: [] } }), { status: 200 });
  }) as typeof fetch;
  try {
    saveWeeklySettings({ weather: false });
    assert.equal((await weekRoute(req("/api/lifelog/week"))).status, 200);
    assert.equal(asked, 0, "止めている時は聞かない");
    saveWeeklySettings({ weather: true });
    process.env.LIFELOG_WEATHER = "off";
    assert.equal((await weekRoute(req("/api/lifelog/week"))).status, 200);
    assert.equal(asked, 0, "環境の変数で止めている時も聞かない");
    delete process.env.LIFELOG_WEATHER;
    assert.equal((await weekRoute(req("/api/lifelog/week"))).status, 200);
    assert.ok(asked > 0, "聞く設定なら聞く");
  } finally {
    globalThis.fetch = real;
  }
  assert.throws(() => saveWeeklySettings({ weather: "yes" }), /weather/);
  assert.equal(getWeeklySettings().weather, true);
});
