/**
 * 守りの記録と知らせ(#329)。漏れても「いつ・どこから・何を」見られたか分かり、怪しい動きはスマホへ知らせる
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { authenticateApi } from "../lib/auth";
import { alertFor, listEvents, recordEvent, shortUa } from "../lib/security";

const headers = (ip: string, ua = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) Safari/604.1") => new Headers({ "fly-client-ip": ip, "user-agent": ua });
const clear = () => {
  getDb().run(sql`DELETE FROM security_events`);
  getDb().run(sql`DELETE FROM meta WHERE key LIKE 'alert.%'`);
};

test("記録: IP と端末を残し、180日より古い記録は消す", () => {
  clear();
  const old = recordEvent("login_ok", { headers: headers("1.1.1.1"), actor: "human" }, new Date(Date.UTC(2026, 0, 1)));
  const e = recordEvent("login_fail", { headers: headers("2.2.2.2") }, new Date(Date.UTC(2026, 9, 22)));
  assert.equal(e.ip, "2.2.2.2");
  assert.match(e.ua ?? "", /iPhone/);
  const ids = listEvents().map((x) => x.id);
  assert.ok(ids.includes(e.id));
  assert.ok(!ids.includes(old.id), "180日より古い");
});

test("知らせ: 新しい場所からのログインだけ知らせる", () => {
  clear();
  const now = new Date(Date.UTC(2026, 9, 22, 3));
  const first = recordEvent("login_ok", { headers: headers("3.3.3.3"), actor: "human" }, now);
  assert.match(alertFor(first, now)?.title ?? "", /新しい場所/);
  const again = recordEvent("login_ok", { headers: headers("3.3.3.3"), actor: "human" }, now);
  assert.equal(alertFor(again, now), null, "前にログインした場所");
});

test("知らせ: 10分に5回の失敗で1回知らせ、1時間は黙る", () => {
  clear();
  const now = new Date(Date.UTC(2026, 9, 22, 4));
  let last = null;
  for (let i = 0; i < 4; i++) last = alertFor(recordEvent("login_fail", { headers: headers("4.4.4.4") }, now), now);
  assert.equal(last, null, "4回までは知らせない");
  assert.match(alertFor(recordEvent("login_fail", { headers: headers("4.4.4.4") }, now), now)?.title ?? "", /失敗が続いて/);
  assert.equal(alertFor(recordEvent("login_fail", { headers: headers("4.4.4.4") }, now), now), null, "続けては送らない");
  const later = new Date(now.getTime() + 61 * 60_000);
  for (let i = 0; i < 4; i++) recordEvent("login_fail", { headers: headers("4.4.4.4") }, later);
  assert.ok(alertFor(recordEvent("login_fail", { headers: headers("4.4.4.4") }, later), later), "1時間たてばまた知らせる");
});

test("知らせ: AIの鍵での書き出しは知らせる。人間の書き出しは知らせない", () => {
  clear();
  const now = new Date();
  assert.match(alertFor(recordEvent("export", { actor: "ai:claude-code:x" }, now), now)?.body ?? "", /ai:claude-code:x/);
  assert.equal(alertFor(recordEvent("export", { actor: "human" }, now), now), null);
});

test("鍵の違う API の呼び出しを記録する", () => {
  clear();
  process.env.API_TOKEN = "unit-token";
  const req = { method: "GET", headers: new Headers({ authorization: "Bearer wrong", "fly-client-ip": "5.5.5.5" }), cookies: { get: () => undefined }, nextUrl: { pathname: "/api/export" } } as never;
  assert.equal(authenticateApi(req), null);
  const [e] = listEvents(1);
  assert.equal(e.kind, "token_fail");
  assert.equal(e.ip, "5.5.5.5");
  assert.equal(e.detail, "/api/export");
});

test("端末の名前を短くする", () => {
  assert.equal(shortUa("Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit Version/26.0 Mobile Safari/604.1"), "iPhone・Safari");
  assert.equal(shortUa("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0 Safari/537.36 Edg/140.0"), "Windows・Edge");
});
