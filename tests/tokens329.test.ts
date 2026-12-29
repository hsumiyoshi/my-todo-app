/**
 * 用途ごとの API の鍵・通知の届け先・暗号化したバックアップ(#329 P2)
 */
import "./setup";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { Decrypter, generateIdentity, identityToRecipient } from "age-encryption";
import { getDb } from "../lib/db";
import { authenticateApi } from "../lib/auth";
import { issueToken, listTokens, revokeToken, scopeAllows } from "../lib/tokens";
import { subscriptionError } from "../lib/push";
import { listEvents } from "../lib/security";
import { GET as backup } from "../app/api/backup/route";

const req = (path: string, token: string, actor?: string) =>
  ({
    method: "POST",
    headers: new Headers({ authorization: `Bearer ${token}`, ...(actor ? { "x-actor-id": actor } : {}) }),
    cookies: { get: () => undefined },
    nextUrl: { pathname: path },
  }) as never;

test("鍵: 用途の外の API は呼べない。結び付けたAIの名前は、X-Actor-Id で変えられない", () => {
  getDb().run(sql`DELETE FROM api_tokens`);
  process.env.API_TOKEN = "legacy-329";
  const dev = issueToken("開発AI", "claude-code:app-dev", "full");
  const cron = issueToken("毎時の cron", null, "cron");
  assert.equal(authenticateApi(req("/api/tasks", dev.token, "claude-code:haruki")), "ai:claude-code:app-dev", "名乗りを変えられない");
  assert.equal(authenticateApi(req("/api/cron", cron.token)), "ai:unknown");
  assert.equal(authenticateApi(req("/api/tasks", cron.token)), null, "cron の鍵でタスクは読めない");
  assert.match(listEvents(1)[0].detail ?? "", /cron/);
  revokeToken(dev.id);
  assert.equal(authenticateApi(req("/api/tasks", dev.token)), null, "取り消した鍵");
  assert.equal(authenticateApi(req("/api/tasks", "legacy-329", "claude-code:alpha")), "ai:claude-code:alpha", "今の API_TOKEN はそのまま使える");
  process.env.API_TOKEN_NEXT = "next-329";
  assert.equal(authenticateApi(req("/api/tasks", "next-329", "claude-code:alpha")), "ai:claude-code:alpha", "入れ替えの間は次の鍵も通す");
  delete process.env.API_TOKEN_NEXT;
  assert.ok(listTokens().every((t) => !("hash" in t)), "一覧にハッシュを出さない");
  assert.ok(scopeAllows("alert", "/api/alerts") && !scopeAllows("alert", "/api/alertsx") && scopeAllows("full", "/api/x"));
});

test("鍵の発行: 名前は必須。AIの名前に使えない文字を断る", () => {
  assert.throws(() => issueToken("  ", null, "full"), /名前/);
  assert.throws(() => issueToken("x", "a b", "full"), /使えない文字/);
  assert.match(issueToken("x", "ai:claude-code:z", "full").token, /^mt_[A-Za-z0-9_-]{40,}$/);
});

test("通知の届け先: ブラウザの通知の届け先だけ。https の既定のポートだけ。10か所まで", () => {
  assert.equal(subscriptionError("https://fcm.googleapis.com/fcm/send/abc", 0), null);
  assert.equal(subscriptionError("https://web.push.apple.com/QH", 0), null);
  assert.match(subscriptionError("https://evil.example/push", 0) ?? "", /届け先ではありません/);
  assert.match(subscriptionError("http://fcm.googleapis.com/x", 0) ?? "", /https/);
  assert.match(subscriptionError("https://fcm.googleapis.com:8443/x", 0) ?? "", /https/);
  assert.match(subscriptionError("https://169.254.169.254/latest", 0) ?? "", /届け先ではありません/);
  assert.match(subscriptionError("https://fcm.googleapis.com/x", 10) ?? "", /10か所/);
});

test("バックアップ: 公開鍵で暗号にした写しを返す。秘密鍵で戻すと SQLite の写し。公開鍵が無ければ 503", async () => {
  delete process.env.APP_PASSWORD;
  delete process.env.BACKUP_AGE_RECIPIENT;
  const r0 = await backup(new NextRequest("http://localhost/api/backup"));
  assert.equal(r0.status, 503);
  const identity = await generateIdentity();
  process.env.BACKUP_AGE_RECIPIENT = await identityToRecipient(identity);
  const r = await backup(new NextRequest("http://localhost/api/backup"));
  assert.equal(r.status, 200);
  const enc = new Uint8Array(await r.arrayBuffer());
  assert.equal(new TextDecoder().decode(enc.slice(0, 21)), "age-encryption.org/v1");
  const d = new Decrypter();
  d.addIdentity(identity);
  // 暗号にする前に縮めてある(#1818)。名前の末尾で分かるようにする
  assert.match(r.headers.get("content-disposition")!, /todo-\d{4}-\d\d-\d\d\.db\.gz\.age"$/);
  const plain = gunzipSync(await d.decrypt(enc));
  assert.equal(new TextDecoder().decode(plain.slice(0, 15)), "SQLite format 3");
  delete process.env.BACKUP_AGE_RECIPIENT;
});
