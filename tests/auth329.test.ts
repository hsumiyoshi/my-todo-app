/**
 * ログインの作り直し(#329)。家計アプリと同じ作りにしたことを固定する。
 * - クッキーは「発行時刻.世代.署名」。パスワードのハッシュをそのまま使わない(盗まれても90日で切れ、全端末ログアウトで消せる)
 * - 本番で APP_PASSWORD が消えたら、誰も入れない(開いたままにしない)
 * - 失敗が続いたら待たせる。ほかのサイトのページからのクッキー付きの書き込みを断る
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  authenticateApi,
  isSessionValid,
  issueSession,
  loginFailed,
  loginSucceeded,
  loginWait,
  resetLoginStrikes,
  revokeSessions,
  SESSION_DAYS,
  verifyPassword,
} from "../lib/auth";

const env = process.env as Record<string, string | undefined>;
function withEnv<T>(vars: Record<string, string | undefined>, fn: () => T): T {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, env[k]]));
  Object.assign(env, vars);
  for (const [k, v] of Object.entries(vars)) if (v === undefined) delete env[k];
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete env[k];
    else env[k] = v;
  }
}

const req = (o: { cookie?: string; method?: string; origin?: string; host?: string; auth?: string }) =>
  ({
    method: o.method ?? "GET",
    headers: new Headers({
      ...(o.origin ? { origin: o.origin } : {}),
      host: o.host ?? "sumiyoshi-todo.fly.dev",
      ...(o.auth ? { authorization: o.auth } : {}),
    }),
    cookies: { get: () => (o.cookie ? { value: o.cookie } : undefined) },
  }) as never;

test("本番で APP_PASSWORD が無い時は、ログインもクッキーも通さない", () => {
  withEnv({ NODE_ENV: "production", APP_PASSWORD: undefined, API_TOKEN: undefined }, () => {
    assert.equal(verifyPassword(""), false);
    assert.equal(verifyPassword("anything"), false);
    assert.equal(isSessionValid("1.0.x"), false);
    assert.equal(authenticateApi(req({})), null, "開発モードの素通りにならない");
  });
  withEnv({ NODE_ENV: "test", APP_PASSWORD: undefined, API_TOKEN: undefined }, () => {
    assert.equal(verifyPassword(""), true, "手元の開発では開く");
    assert.equal(authenticateApi(req({})), "human");
  });
});

test("クッキー: 署名・期限・全端末ログアウト・パスワードの変更で無効になる。古い形(パスワードのハッシュ)は通さない", () => {
  withEnv({ NODE_ENV: "production", APP_PASSWORD: "pw-329-a" }, () => {
    const now = Date.UTC(2026, 9, 22);
    const c = issueSession(now)!;
    assert.match(c, /^\d+\.\d+\.[A-Za-z0-9_-]+$/);
    assert.ok(isSessionValid(c, now));
    assert.ok(isSessionValid(c, now + (SESSION_DAYS - 1) * 86400_000));
    assert.ok(!isSessionValid(c, now + (SESSION_DAYS + 1) * 86400_000), "期限切れ");
    assert.ok(!isSessionValid(c.replace(/.$/, (ch) => (ch === "A" ? "B" : "A")), now), "書き換え");
    const old = createHash("sha256").update("todo-session:pw-329-a").digest("hex");
    assert.ok(!isSessionValid(old, now), "前の作りのクッキー");
    assert.equal(authenticateApi(req({ cookie: c })), "human");
    revokeSessions();
    assert.ok(!isSessionValid(c, now), "すべての端末からログアウト");
    const c2 = issueSession(now)!;
    assert.ok(isSessionValid(c2, now));
    env.APP_PASSWORD = "pw-329-b";
    assert.ok(!isSessionValid(c2, now), "パスワードを変えたら入り直し");
  });
});

test("ほかのサイトのページからの、クッキー付きの書き込みを断る(Bearer は対象外)", () => {
  withEnv({ NODE_ENV: "production", APP_PASSWORD: "pw-329-c", API_TOKEN: "tok-329" }, () => {
    const c = issueSession()!;
    assert.equal(authenticateApi(req({ cookie: c, method: "POST", origin: "https://evil.example" })), null);
    assert.equal(authenticateApi(req({ cookie: c, method: "POST", origin: "https://sumiyoshi-todo.fly.dev" })), "human");
    assert.equal(authenticateApi(req({ cookie: c, method: "GET", origin: "https://evil.example" })), "human", "読むだけは対象外");
    assert.equal(authenticateApi(req({ method: "POST", origin: "https://evil.example", auth: "Bearer tok-329" })), "ai:unknown");
    assert.equal(authenticateApi(req({ cookie: c, auth: "Bearer wrong" })), null, "鍵を間違えたらクッキーに回さない");
  });
});

test("ログインの試行: IP ごとに5回まで待たずに試せる。成功したら数え直す", () => {
  resetLoginStrikes();
  const now = Date.UTC(2026, 9, 22);
  for (let i = 0; i < 5; i++) loginFailed("9.9.9.9", now);
  assert.equal(loginWait("9.9.9.9", now), 0);
  loginFailed("9.9.9.9", now);
  assert.ok(loginWait("9.9.9.9", now) > 0);
  assert.equal(loginWait("8.8.8.8", now), 0, "ほかの IP は待たせない(全体の上限の手前)");
  loginSucceeded("9.9.9.9");
  assert.equal(loginWait("9.9.9.9", now), 0);
});
