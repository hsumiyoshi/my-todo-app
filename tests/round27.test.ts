/**
 * 27回目のレビューの高の指摘を固定する
 * - 前にログインできた場所を、失敗を数える単位(IPv6 は /64)で見る。一時アドレスの持ち主を締め出さない
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { loginFailed, loginWait, resetLoginStrikes } from "../lib/auth";
import { alertFor, hasLoggedInFrom, recordEvent } from "../lib/security";

const at = (ip: string) => ({ headers: new Headers({ "fly-client-ip": ip }), actor: "human" });
const clear = () => {
  getDb().run(sql`DELETE FROM security_events`);
  getDb().run(sql`DELETE FROM meta WHERE key LIKE 'alert.%'`);
};

test("27回目: IPv6 の一時アドレスが替わっても、同じ /64 なら前にログインできた場所に数え、全体の待ちをかけない", () => {
  resetLoginStrikes();
  clear();
  const now = Date.now();
  recordEvent("login_ok", at("2001:db8:10:20::aaaa"));
  for (let i = 0; i < 50; i++) loginFailed(`203.0.113.${i}`, now);
  assert.equal(loginWait("2001:db8:10:20::bbbb", now), 0, "同じ /64 の別のアドレス");
  assert.equal(loginWait("2001:db8:10:20:1:2:3:4", now), 0, "同じ /64 の長い形");
  assert.ok(loginWait("2001:db8:10:21::aaaa", now) > 0, "隣の /64 は初めての場所");
  assert.ok(loginWait("198.51.100.9", now) > 0, "初めての IPv4");
  resetLoginStrikes();
});

test("27回目: IPv4 は完全に同じ所だけを、前にログインできた場所に数える", () => {
  clear();
  recordEvent("login_ok", at("192.0.2.10"));
  assert.equal(hasLoggedInFrom("192.0.2.10"), true);
  assert.equal(hasLoggedInFrom("::ffff:192.0.2.10"), true, "IPv4 を包んだ形は中の IPv4");
  assert.equal(hasLoggedInFrom("192.0.2.11"), false);
  assert.equal(hasLoggedInFrom(""), false);
  assert.equal(hasLoggedInFrom("unknown"), false);
});

test("27回目: 新しい場所の知らせも /64 で見る。一時アドレスが替わるたびには知らせない", () => {
  clear();
  const now = new Date(Date.UTC(2026, 9, 25, 3));
  const first = recordEvent("login_ok", at("2001:db8:aa:bb::1"), now);
  assert.match(alertFor(first, now)?.title ?? "", /新しい場所/, "初めての回線");
  const next = recordEvent("login_ok", at("2001:db8:aa:bb::2"), now);
  assert.equal(alertFor(next, now), null, "同じ /64");
  const other = recordEvent("login_ok", at("2001:db8:aa:cc::1"), now);
  assert.match(alertFor(other, now)?.title ?? "", /新しい場所/, "別の /64");
});
