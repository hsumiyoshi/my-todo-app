/**
 * カレンダーの天気(#330)。気象庁の予報を日ごとの天気にし、3時間に1回だけ取りに行く。
 * 取れない時は絵を出さないだけにする(予定の画面は止めない)
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { getWeather, parseJma, resetWeather, weatherOf } from "../lib/weather";
import { GET as weatherRoute } from "../app/api/weather/route";

// 2026-10-23 11時に出た東京都の予報(気象庁の公開データ)
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/jma-130000.json"), "utf8"));

test("予報を日ごとにする: 今日から7日先まで。3日分の予報を優先し、週間予報で埋める", () => {
  const days = parseJma(fixture, "2026-10-23");
  assert.deepEqual(
    days.map((d) => d.date),
    ["2026-10-23", "2026-10-24", "2026-10-25", "2026-10-26", "2026-10-27", "2026-10-28", "2026-10-29", "2026-10-30"],
  );
  const [today, tomorrow, third] = days;
  assert.deepEqual({ ...today }, { date: "2026-10-23", code: "111", label: "晴後曇", icon: "🌤️", pop: 0, max: 21, min: null }, "今日の0時の値は最低に使わない");
  assert.equal(tomorrow.pop, 70, "6時間ごとの降水確率の一番高い値");
  assert.deepEqual([tomorrow.max, tomorrow.min], [17, 16], "明日の気温は3日分の予報から");
  assert.equal(third.pop, 60, "3日分の予報に無い日は、週間予報の降水確率");
  assert.equal(days.at(-1)!.max, 19);
});

test("予報を日ごとにする: 今日より前の日は捨てる。形が違えば何も返さない", () => {
  assert.equal(parseJma(fixture, "2026-10-24")[0].date, "2026-10-24");
  assert.deepEqual(parseJma(null, "2026-10-23"), []);
  assert.deepEqual(parseJma({ error: "x" }, "2026-10-23"), []);
  assert.deepEqual(parseJma([{}, {}], "2026-10-23"), []);
});

test("天気の符号を絵にする", () => {
  const icon = (c: string) => weatherOf(c).icon;
  assert.equal(icon("100"), "☀️");
  assert.equal(icon("101"), "🌤️", "晴時々曇");
  assert.equal(icon("200"), "☁️");
  assert.equal(icon("201"), "⛅", "曇時々晴");
  assert.equal(icon("102"), "🌦️", "晴一時雨");
  assert.equal(icon("300"), "🌧️");
  assert.equal(icon("202"), "🌧️", "曇一時雨");
  assert.equal(icon("400"), "❄️");
  assert.equal(icon("104"), "🌨️", "晴一時雪");
  assert.equal(icon("108"), "⛈️", "晴一時雨か雷雨");
  assert.equal(icon("123"), "☀️", "晴山沿い雷雨は、街では晴れ");
  assert.deepEqual(weatherOf("399"), { icon: "🌧️", label: "雨" }, "表に無い符号は百の位で");
  assert.deepEqual(weatherOf("x"), { icon: "☁️", label: "曇" });
});

test("取りに行くのは3時間に1回。同時に来ても1回。取れなければ古い控えを返し、15分は取りに行かない", async () => {
  getDb().run(sql`DELETE FROM meta WHERE key LIKE 'weather.%'`);
  resetWeather();
  let calls = 0;
  let fail = false;
  const fetcher = async () => {
    calls++;
    await new Promise((r) => setTimeout(r, 5));
    if (fail) throw new Error("down");
    return fixture;
  };
  const t0 = new Date("2026-10-23T03:00:00Z"); // 日本時間 12時
  const [a, b] = await Promise.all([getWeather(t0, fetcher), getWeather(t0, fetcher)]);
  assert.equal(calls, 1, "同時に来ても1回");
  assert.equal(a.days.length, 8);
  assert.equal(b.days.length, 8);
  await getWeather(new Date(t0.getTime() + 2 * 3600_000), fetcher);
  assert.equal(calls, 1, "3時間たつまでは控えを使う");
  fail = true;
  const later = new Date(t0.getTime() + 4 * 3600_000);
  const stale = await getWeather(later, fetcher);
  assert.equal(calls, 2);
  assert.equal(stale.days.length, 8, "取れなくても古い控えを返す");
  await getWeather(new Date(later.getTime() + 5 * 60_000), fetcher);
  assert.equal(calls, 2, "失敗の後15分は取りに行かない");
  const nextDay = await getWeather(new Date("2026-10-24T03:00:00Z"), fetcher);
  assert.equal(nextDay.days[0].date, "2026-10-24", "過ぎた日は出さない");
  resetWeather();
});

test("天気の API は、ログインか鍵が要る", async () => {
  process.env.APP_PASSWORD = "weather-test-password";
  try {
    const res = await weatherRoute(new NextRequest("http://localhost/api/weather"));
    assert.equal(res.status, 401);
  } finally {
    delete process.env.APP_PASSWORD;
  }
});
