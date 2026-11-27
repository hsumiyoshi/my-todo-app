/**
 * #906 の A1・A2: ホーム画面アプリを開いた時の決まり(lib/launch.ts)。
 * A1: 画面を描く前に、頭の短いスクリプト(LAUNCH_BOOT)でホームへ移す(前は Todo の画面が一瞬出てから移った)
 * A2: AI 画面は、その日の最初に開いた時だけホームへ移す(前は30分離れるとホームへ戻った)
 * 頭のスクリプトは文字で書くので、決まりの関数(launchGoesHome)と同じ答えになるかを、作り物の窓で試す
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { LAUNCH_BOOT, LAUNCH_DAY_KEY, launchGoesHome, NEW_VISIT_MS, VISIT_STATE_KEY } from "../lib/launch";

const TODAY = "2031-03-20";
// 日本の 2031-03-20 12:00
const NOW = Date.parse("2031-03-20T03:00:00Z");

/** 作り物の窓で頭のスクリプトを動かし、ホームへ移したかと、残した日を返す */
function boot(o: { url: string; standalone?: boolean; seenAgoMs?: number | null; lastDay?: string | null; storageThrows?: boolean }) {
  const u = new URL(o.url, "https://app.example");
  const local = new Map<string, string>(o.lastDay ? [[LAUNCH_DAY_KEY, o.lastDay]] : []);
  const session = new Map<string, string>(
    o.seenAgoMs === null || o.seenAgoMs === undefined ? [] : [[VISIT_STATE_KEY, JSON.stringify({ sid: "abc123", path: "/x", since: 0, seen: NOW - o.seenAgoMs, hidden: true })]]
  );
  const store = (m: Map<string, string>) => ({
    getItem: (k: string) => {
      if (o.storageThrows) throw new Error("blocked");
      return m.get(k) ?? null;
    },
    setItem: (k: string, v: string) => {
      if (o.storageThrows) throw new Error("blocked");
      m.set(k, v);
    },
  });
  let replaced: string | null = null;
  const window = {
    matchMedia: () => ({ matches: o.standalone !== false }),
    navigator: {},
    location: { pathname: u.pathname, search: u.search, replace: (to: string) => (replaced = to) },
    localStorage: store(local),
    sessionStorage: store(session),
  };
  const RealDate = Date;
  class FixedDate extends RealDate {
    static now() {
      return NOW;
    }
  }
  vm.runInNewContext(LAUNCH_BOOT, { window, Date: FixedDate, Intl, URLSearchParams, JSON, RegExp });
  return { home: replaced === "/", day: local.get(LAUNCH_DAY_KEY) ?? null };
}

test("決まり: そのままにする画面・通知・30分以内。AI 画面はその日の最初だけ。ほかはホームへ", () => {
  const base = { hasSrc: false, resumed: false, lastDay: TODAY, today: TODAY };
  for (const path of ["/", "/start", "/capture", "/login", "/tasks/abc"]) assert.equal(launchGoesHome({ ...base, path }), false, path);
  for (const path of ["/todo", "/inbox", "/timeline", "/items"]) assert.equal(launchGoesHome({ ...base, path }), true, path);
  assert.equal(launchGoesHome({ ...base, path: "/todo", hasSrc: true }), false, "通知から開いた時");
  assert.equal(launchGoesHome({ ...base, path: "/todo", resumed: true }), false, "30分以内");
  assert.equal(launchGoesHome({ ...base, path: "/ai" }), false, "AI 画面: 今日もう開いた");
  assert.equal(launchGoesHome({ ...base, path: "/ai", lastDay: "2031-03-19" }), true, "AI 画面: 今日の最初");
  assert.equal(launchGoesHome({ ...base, path: "/ai", lastDay: null }), true, "AI 画面: 開いた日が分からない");
});

test("頭のスクリプトは、決まりの関数と同じ答えを出す", () => {
  const cases: { url: string; seenAgoMs?: number | null; lastDay?: string | null }[] = [];
  for (const url of ["/", "/todo", "/todo/", "/ai", "/ai?src=push-reply", "/todo?src=push", "/start", "/capture", "/tasks/xyz", "/items", "/login"])
    for (const seenAgoMs of [null, NEW_VISIT_MS - 1000, NEW_VISIT_MS + 1000])
      for (const lastDay of [null, "2031-03-19", TODAY]) cases.push({ url, seenAgoMs, lastDay });
  for (const c of cases) {
    const u = new URL(c.url, "https://app.example");
    const want = launchGoesHome({
      path: u.pathname.replace(/\/+$/, "") || "/",
      hasSrc: u.searchParams.has("src"),
      resumed: c.seenAgoMs !== null && c.seenAgoMs !== undefined && c.seenAgoMs <= NEW_VISIT_MS,
      lastDay: c.lastDay ?? null,
      today: TODAY,
    });
    assert.equal(boot(c).home, want, JSON.stringify(c));
  }
});

test("頭のスクリプトは、開いた日(日本の日付)を残す。ブラウザのタブでは何もしない。保存が使えなくても止まらない", () => {
  assert.equal(boot({ url: "/ai", lastDay: "2031-03-19" }).day, TODAY);
  const tab = boot({ url: "/todo", standalone: false });
  assert.deepEqual(tab, { home: false, day: null }, "ブラウザのタブは移さず、日も残さない");
  assert.equal(boot({ url: "/todo", storageThrows: true }).home, true, "保存が使えない時も、決まりどおり移す");
  assert.equal(boot({ url: "/ai", storageThrows: true }).home, true, "AI 画面は、開いた日が分からないのでホームへ");
});
