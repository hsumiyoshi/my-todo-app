/**
 * #329 の見直しで見つかった穴を、二度と開けないために固定する。
 * - 同時に送ったログインが、待ちをすり抜けてパスワードの照合まで進まない
 * - ほかから失敗を送り続けても、前にログインできた場所の持ち主は締め出されない
 * - IPv6 は /64 でまとめて数える(末尾を替えて数を逃れられない)
 * - ほかのサイトからのクッキー付きの呼び出しは、GET でも断る
 * - 鍵の無い相手が、記録の行で容量を埋められない
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { foreignOrigin, ipKey, loginFailed, loginWait, resetLoginStrikes } from "../lib/auth";
import { listEvents, recordEvent, resetThinning, track } from "../lib/security";
import { POST as login } from "../app/api/login/route";

const env = process.env as Record<string, string | undefined>;
const clearEvents = () => {
  getDb().run(sql`DELETE FROM security_events`);
  getDb().run(sql`DELETE FROM meta WHERE key LIKE 'alert.%'`);
  resetThinning();
};

test("同時に送ったログインは、待ちをすり抜けない(本文を読んでから、待ちの確かめと失敗の数えを続けて行う)", async () => {
  resetLoginStrikes();
  clearEvents();
  env.APP_PASSWORD = "the-right-password-329";
  try {
    const send = () =>
      login(
        new NextRequest("http://localhost/api/login", {
          method: "POST",
          headers: { "content-type": "application/json", "fly-client-ip": "7.7.7.7" },
          body: JSON.stringify({ password: "wrong" }),
        }),
      );
    const codes = (await Promise.all(Array.from({ length: 200 }, send))).map((r) => r.status);
    const checked = codes.filter((c) => c === 401).length;
    assert.ok(checked <= 21, `照合まで進んだのは ${checked} 件(IP ごとに5回、全体で20回の手前まで)`);
    assert.ok(codes.filter((c) => c === 429).length >= 179);
  } finally {
    delete env.APP_PASSWORD;
    resetLoginStrikes();
  }
});

test("全体の待ちは、前にログインできた場所にはかけない(ほかからの失敗で、持ち主を締め出さない)", () => {
  resetLoginStrikes();
  clearEvents();
  const now = Date.now();
  recordEvent("login_ok", { headers: new Headers({ "fly-client-ip": "10.0.0.1" }), actor: "human" });
  for (let i = 0; i < 30; i++) loginFailed(`203.0.113.${i}`, now);
  assert.ok(loginWait("198.51.100.9", now) > 0, "初めての場所は、全体の待ちを受ける");
  assert.equal(loginWait("10.0.0.1", now), 0, "前にログインできた場所は待たない");
  resetLoginStrikes();
});

test("IPv6 は /64 でまとめて数える。IPv4 を包んだ形は中の IPv4 で数える", () => {
  assert.equal(ipKey("2001:db8:1:2:aaaa:bbbb:cccc:dddd"), "2001:db8:1:2::/64");
  assert.equal(ipKey("2001:db8:1:2::1"), "2001:db8:1:2::/64");
  assert.equal(ipKey("2001:DB8::1"), "2001:db8:0:0::/64");
  assert.equal(ipKey("::ffff:192.0.2.1"), "192.0.2.1");
  assert.equal(ipKey("192.0.2.1"), "192.0.2.1");
  resetLoginStrikes();
  const now = Date.now();
  for (let i = 0; i < 6; i++) loginFailed(`2001:db8:1:2::${i + 1}`, now);
  assert.ok(loginWait("2001:db8:1:2::ffff", now) > 0, "同じ /64 の別の末尾も待たせる");
  assert.equal(loginWait("2001:db8:1:3::1", now), 0, "隣の /64 は待たせない");
  resetLoginStrikes();
});

test("ほかのサイトからのクッキー付きの呼び出しは、GET でも断る", () => {
  const r = (method: string, h: Record<string, string>) => ({ method, headers: new Headers({ host: "sumiyoshi-todo.fly.dev", ...h }) });
  assert.equal(foreignOrigin(r("GET", { "sec-fetch-site": "cross-site" })), true, "リンクを踏ませてバックアップを動かせない");
  assert.equal(foreignOrigin(r("GET", { "sec-fetch-site": "same-site" })), true, "fly.dev のほかのアプリから");
  assert.equal(foreignOrigin(r("GET", { "sec-fetch-site": "same-origin" })), false);
  assert.equal(foreignOrigin(r("GET", { "sec-fetch-site": "none" })), false, "アドレス欄やブックマークから");
  assert.equal(foreignOrigin(r("GET", {})), false, "ブラウザ以外(curl など)はクッキーを持たない");
  assert.equal(foreignOrigin(r("POST", { origin: "https://evil.example" })), true);
});

test("鍵の違う呼び出しは、IP ごとに1分1行まで残す。知らせは間引く前の回数で決める", () => {
  clearEvents();
  const h = new Headers({ "fly-client-ip": "192.0.2.50" });
  for (let i = 0; i < 300; i++) track("token_fail", { headers: h, detail: "/api/export" });
  const rows = listEvents(500).filter((e) => e.kind === "token_fail");
  assert.equal(rows.length, 1, "300回でも1行");
  const alerted = getDb().get<{ value: string }>(sql`SELECT value FROM meta WHERE key = 'alert.token_fail'`);
  assert.ok(alerted, "1行しか残さなくても、続いていることは知らせる");
  for (let i = 0; i < 100; i++) track("login_wait", { headers: new Headers({ "fly-client-ip": `198.51.100.${i}` }) });
  const thinned = listEvents(500).filter((e) => e.kind === "login_wait" || e.kind === "token_fail");
  assert.equal(thinned.length, 30, "IP を替えても、全体で1分30行まで(鍵の違う呼び出しの1行を含む)");
  clearEvents();
});
