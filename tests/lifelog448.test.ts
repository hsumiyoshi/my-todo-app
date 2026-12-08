/**
 * #448 記録庫: 週の集計。名札ごとの時間・副業の時間・アプリ別の開いた回数・健康を、日ごと・週の合計・1日の平均で出す。
 * AI は集計の数だけを読める(MCP の lifelog_week)。人間が画面で止められる。緯度経度・URL・題名・場所名・名札の位置・決済は返さない
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { getLifelogDb } from "../lib/lifelog/db";
import { receive } from "../lib/lifelog/store";
import {
  aiWeekSummary,
  buildWeek,
  getWeeklySettings,
  normalizeHost,
  resolveWeekStart,
  saveWeeklySettings,
  sideJobCandidates,
  weekSummary,
  type WeekInput,
} from "../lib/lifelog/week";
import { weekStartOf, type WeeklySettings } from "../lib/lifelog/model";

const reset = () => {
  getLifelogDb().run(sql`DELETE FROM lifelog_events`);
  getLifelogDb().run(sql`DELETE FROM lifelog_meta`);
};
/** 日本時間の時刻(ミリ秒) */
const jst = (s: string) => Date.parse(`${s}+09:00`);
const HOME = { lat: 35.0, lon: 139.0 };
/** 家から約1km 北 */
const AWAY = { lat: 35.009, lon: 139.0 };
const SETTINGS: WeeklySettings = {
  places: [{ name: "家", ...HOME, radiusM: 150 }],
  sideJob: { hosts: ["claude.ai", "github.com"], apps: ["Claude"] },
  aiRead: true,
  weather: false,
  voiceShare: true,
};
const input = (over: Partial<WeekInput>): WeekInput => ({
  weekStart: "2031-07-07",
  now: jst("2031-07-08T12:00:00"),
  settings: SETTINGS,
  points: [],
  web: [],
  apps: [],
  health: {},
  ...over,
});

test("週は月曜から。月曜でない日付は、その日を含む週の月曜にする", () => {
  assert.equal(weekStartOf("2026-11-02"), "2026-11-02");
  assert.equal(weekStartOf("2026-11-04"), "2026-11-02");
  assert.equal(weekStartOf("2026-11-08"), "2026-11-02");
  assert.equal(resolveWeekStart(undefined, new Date("2026-11-04T16:00:00Z")), "2026-11-02", "日本時間の 11/5(木)は 11/2 の週");
  assert.equal(resolveWeekStart(undefined, new Date("2026-11-08T15:30:00Z")), "2026-11-09", "日本時間の 11/9 0:30 は次の週");
  assert.throws(() => resolveWeekStart("11/2"), /YYYY-MM-DD/);
});

test("場所: 点から次の点までを前の点の名札で数え、最後の点は今まで続く。先の日は数えない", () => {
  const w = buildWeek(
    input({
      points: [
        { t: jst("2031-07-06T22:00:00"), ...HOME }, // 週の前の最後の点(家)
        { t: jst("2031-07-07T08:00:00"), ...AWAY },
        { t: jst("2031-07-07T18:00:00"), ...HOME },
      ],
    }),
  );
  assert.deepEqual(w.placeNames, ["家", "外", "不明"]);
  assert.deepEqual(w.days[0].placeMin, { 家: 840, 外: 600, 不明: 0 }, "月曜: 0〜8時と18〜24時が家、8〜18時が外");
  assert.deepEqual(w.days[1].placeMin, { 家: 720, 外: 0, 不明: 0 }, "火曜: 今(12時)まで家");
  assert.deepEqual(w.days[2], {
    day: "2031-07-09",
    future: true,
    placeMin: { 家: 0, 外: 0, 不明: 0 },
    sideJobMin: 0,
    appOpens: {},
    steps: null,
    distanceKm: null,
    floors: null,
    sleep: null,
    mood: null,
    weather: null,
    stayKindMin: {},
  });
  assert.deepEqual(w.total.placeMin, { 家: 1560, 外: 600, 不明: 0 });
  assert.deepEqual(w.average.placeMin, { 家: 780, 外: 300, 不明: 0 }, "今日までの2日で割る");
  assert.equal(w.averageOver.time, 2);
});

test("場所: 24時間を超える空きは不明。誤差の大きい点は使わない。重なる名札は近い方", () => {
  const gap = buildWeek(input({ points: [{ t: jst("2031-07-05T10:00:00"), ...HOME }] }));
  assert.deepEqual(gap.days[0].placeMin, { 家: 0, 外: 0, 不明: 1440 }, "土曜10時の点は日曜10時まで。月曜は不明");
  const noisy = buildWeek(
    input({
      points: [
        { t: jst("2031-07-07T00:00:00"), ...HOME },
        { t: jst("2031-07-07T06:00:00"), ...AWAY, accuracy: 500 },
      ],
      now: jst("2031-07-07T12:00:00"),
    }),
  );
  assert.deepEqual(noisy.days[0].placeMin, { 家: 720, 外: 0, 不明: 0 });
  const two = buildWeek(
    input({
      settings: {
        ...SETTINGS,
        places: [
          { name: "家", ...HOME, radiusM: 2000 },
          { name: "会社", ...AWAY, radiusM: 300 },
        ],
      },
      points: [{ t: jst("2031-07-07T00:00:00"), ...AWAY }],
      now: jst("2031-07-07T01:00:00"),
    }),
  );
  assert.deepEqual(two.days[0].placeMin, { 家: 0, 会社: 60, 外: 0, 不明: 0 });
});

test("副業: 閲覧は次の閲覧まで(10分まで)、アプリは開いた〜閉じた。端末ごとに見て、重なりは1回", () => {
  const w = buildWeek(
    input({
      web: [
        { t: jst("2031-07-07T09:00:00"), host: "claude.ai" }, // 次の閲覧(9:04)まで 4分
        { t: jst("2031-07-07T09:02:00"), host: "claude.ai", local: false }, // 別の端末。10分 → 9:00〜9:12 にまとまる
        { t: jst("2031-07-07T09:04:00"), host: "news.example.com" },
        { t: jst("2031-07-07T09:30:00"), host: "gist.github.com" }, // github.com の下のサイト。10分まで
      ],
      apps: [
        {
          t: jst("2031-07-07T09:35:00"),
          day: "2031-07-07",
          app: "Claude",
          action: "open",
        }, // 9:30〜9:50 にまとまる
        {
          t: jst("2031-07-07T09:50:00"),
          day: "2031-07-07",
          app: "Claude",
          action: "close",
        },
        {
          t: jst("2031-07-07T09:51:00"),
          day: "2031-07-07",
          app: "Claude",
          action: "close",
        },
        {
          t: jst("2031-07-07T12:00:00"),
          day: "2031-07-07",
          app: "LINE",
          action: "open",
        },
        {
          t: jst("2031-07-07T12:30:00"),
          day: "2031-07-07",
          app: "LINE",
          action: "close",
        },
        {
          t: jst("2031-07-07T20:00:00"),
          day: "2031-07-07",
          app: "claude",
          action: "open",
        }, // 閉じたが届かない → 10分
      ],
    }),
  );
  assert.equal(w.days[0].sideJobMin, 12 + 20 + 10);
  assert.deepEqual(w.days[0].appOpens, { Claude: 1, LINE: 1, claude: 1 });
});

test("副業: 日をまたぐ区間は、日本時間の0時で分ける", () => {
  const w = buildWeek(input({ web: [{ t: jst("2031-07-07T23:55:00"), host: "claude.ai" }] }));
  assert.deepEqual([w.days[0].sideJobMin, w.days[1].sideJobMin], [5, 5]);
});

test("アプリの回数と健康: 週の合計は多い順。平均は、アプリは今日までの日数、健康は値のある日数で割る", () => {
  const open = (day: string, app: string) => ({
    t: jst(`${day}T10:00:00`),
    day,
    app,
    action: "open" as const,
  });
  const w = buildWeek(
    input({
      apps: [open("2031-07-07", "LINE"), open("2031-07-07", "Safari"), open("2031-07-08", "Safari"), open("2031-07-08", "Safari")],
      health: {
        "2031-07-07": { steps: 8000, distanceKm: 5.5, floors: 10 },
        "2031-07-08": { steps: 6001, distanceKm: 4.25 },
      },
    }),
  );
  assert.deepEqual(w.total.appOpens, { Safari: 3, LINE: 1 });
  assert.deepEqual(Object.keys(w.total.appOpens), ["Safari", "LINE"]);
  assert.deepEqual(w.average.appOpens, { Safari: 1.5, LINE: 0.5 });
  assert.deepEqual([w.total.steps, w.total.distanceKm, w.total.floors], [14001, 9.75, 10]);
  assert.deepEqual([w.average.steps, w.average.distanceKm, w.average.floors], [7001, 4.88, 10]);
  assert.deepEqual(w.averageOver, {
    time: 2,
    steps: 2,
    distanceKm: 2,
    floors: 1,
    sleep: 0,
    mood: 0,
  });
  assert.equal(buildWeek(input({})).average.steps, null, "健康の無い週の平均は null");
});

test("設定: 名札は名前を重ねず、「外」「不明」は使えない。半径は30〜2000m。サイトはホスト名に直す", () => {
  reset();
  assert.deepEqual(
    getWeeklySettings(),
    { places: [], sideJob: { hosts: [], apps: [] }, aiRead: true, weather: true, voiceShare: true },
    "AI の口は、人間が止めるまで開いている",
  );
  const s = saveWeeklySettings({
    places: [{ name: " 家 ", ...HOME }],
    sideJob: {
      hosts: ["https://Claude.ai/chat", "github.com", "claude.ai"],
      apps: [" Claude ", "my-todo"],
    },
  });
  assert.deepEqual(s.places, [{ name: "家", ...HOME, radiusM: 150 }]);
  assert.deepEqual(s.sideJob, {
    hosts: ["claude.ai", "github.com"],
    apps: ["Claude", "my-todo"],
  });
  assert.throws(() => saveWeeklySettings({ places: [{ name: "外", ...HOME }] }), /名札にできません/);
  assert.throws(() => saveWeeklySettings({ places: [{ name: "不明", ...HOME }] }), /名札にできません/);
  assert.throws(
    () =>
      saveWeeklySettings({
        places: [
          { name: "家", ...HOME },
          { name: "家", ...AWAY },
        ],
      }),
    /重なって/,
  );
  assert.throws(() => saveWeeklySettings({ places: [{ name: "家", ...HOME, radiusM: 10 }] }), /30〜2000m/);
  assert.throws(() => saveWeeklySettings({ places: [{ name: "家", lat: 91, lon: 0 }] }), /位置/);
  assert.throws(() => saveWeeklySettings({ sideJob: { hosts: ["not a host"] } }), /読めません/);
  assert.throws(() => saveWeeklySettings({ aiRead: "no" }), /aiRead/);
  assert.equal(normalizeHost("localhost"), null);
  // 送らなかった欄は変わらない
  assert.deepEqual(saveWeeklySettings({ aiRead: false }).places, s.places);
});

test("記録から週の集計を作る。AI の口は止めると断り、緯度経度・URL・題名・場所名・決済を返さない", () => {
  reset();
  const now = new Date("2031-07-08T03:00:00Z"); // 日本時間 7/8(火) 12:00
  saveWeeklySettings(SETTINGS);
  receive(
    {
      events: [
        // 週の前。誤差が大きい点は使わず、その前の家の点(20時)から週が始まる
        { type: "location", at: "2031-07-06T21:00:00+09:00", lat: 35.0, lon: 139.0, accuracy: 900 },
        { type: "location", at: "2031-07-06T20:00:00+09:00", lat: 35.0, lon: 139.0 },
        {
          type: "location",
          at: "2031-07-07T08:00:00+09:00",
          lat: 35.0,
          lon: 139.0,
          place: "秘密の家",
        },
        {
          type: "location",
          at: "2031-07-07T09:00:00+09:00",
          lat: 35.0123,
          lon: 139.0456,
        },
        {
          type: "web",
          at: "2031-07-07T10:00:00+09:00",
          url: "https://claude.ai/chat/secret-chat",
          title: "秘密の題名",
        },
        {
          type: "app",
          at: "2031-07-07T11:00:00+09:00",
          app: "LINE",
          action: "open",
        },
        {
          type: "payment",
          at: "2031-07-07T12:00:00+09:00",
          merchant: "テストの店",
          amount: 777,
        },
      ],
    },
    now,
  );
  receive({ type: "health", date: "2031-07-07", steps: 8123 }, now);
  const w = weekSummary("2031-07-09", now);
  assert.equal(w.weekStart, "2031-07-07");
  assert.deepEqual(w.days[0].placeMin, { 家: 540, 外: 900, 不明: 0 }, "週の始まりは、週の前の最後の点(家)から続く");
  assert.deepEqual(weekSummary("2031-06-30", now).days[6].placeMin, { 家: 240, 外: 0, 不明: 1200 }, "前の週の日曜は、20時の点より前が不明");
  assert.equal(w.days[0].sideJobMin, 10);
  assert.deepEqual(w.days[0].appOpens, { LINE: 1 });
  assert.equal(w.days[0].steps, 8123);

  const ai = JSON.stringify(aiWeekSummary("2031-07-07", now));
  for (const secret of ["35.0123", "139.0456", "claude.ai", "secret-chat", "秘密の題名", "秘密の家", "テストの店", "777"]) {
    assert.ok(!ai.includes(secret), `AI に返していない: ${secret}`);
  }
  saveWeeklySettings({ aiRead: false });
  assert.throws(() => aiWeekSummary(undefined, now), /止めています/);
  assert.equal(weekSummary(undefined, now).weekStart, "2031-07-07", "人間の画面は止めても読める");
});

test("副業の候補は、28日分のサイトとアプリを多い順に出す", () => {
  reset();
  const now = new Date("2031-07-08T03:00:00Z");
  const web = (min: number, url: string) => ({
    type: "web",
    at: new Date(now.getTime() - min * 60_000).toISOString(),
    url,
  });
  receive(
    {
      events: [web(1, "https://github.com/a"), web(2, "https://claude.ai/"), web(3, "https://github.com/b")],
    },
    now,
  );
  receive(
    {
      type: "app",
      at: "2031-07-08T10:00:00+09:00",
      app: "Claude",
      action: "open",
    },
    now,
  );
  assert.deepEqual(sideJobCandidates(now), {
    hosts: [
      { host: "github.com", n: 2 },
      { host: "claude.ai", n: 1 },
    ],
    apps: [{ app: "Claude", n: 1 }],
  });
});
