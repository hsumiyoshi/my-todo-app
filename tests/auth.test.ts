import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { isApiTokenValid, isSessionValid, issueSession } from "../lib/auth";
import { getDb } from "../lib/db";
import { PUBLIC_PATH } from "../middleware";

const env = process.env as Record<string, string | undefined>;
function withEnv(vars: Record<string, string | undefined>, fn: () => void) {
  const prev = Object.fromEntries(Object.keys(vars).map((k) => [k, env[k]]));
  for (const [k, v] of Object.entries(vars)) if (v === undefined) delete env[k];
  else env[k] = v;
  try {
    fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) if (v === undefined) delete env[k];
    else env[k] = v;
  }
}

test("セッション用のトークン: 無ければ誰も入れない。違えば断る", () => {
  withEnv({ RENSHU_API_TOKEN: undefined }, () => assert.equal(isApiTokenValid("Bearer x"), false));
  withEnv({ RENSHU_API_TOKEN: "secret-token" }, () => {
    assert.equal(isApiTokenValid("Bearer secret-token"), true);
    assert.equal(isApiTokenValid("Bearer wrong"), false);
    assert.equal(isApiTokenValid(null), false);
  });
});

test("ログイン: 本番で APP_PASSWORD が無ければ入れない。発行したクッキーは通る", () => {
  const db = getDb();
  withEnv({ NODE_ENV: "production", APP_PASSWORD: undefined }, () => assert.equal(isSessionValid(undefined, Date.now(), db), false));
  withEnv({ APP_PASSWORD: "pw" }, () => {
    const c = issueSession(Date.now(), db)!;
    assert.equal(isSessionValid(c, Date.now(), db), true);
    assert.equal(isSessionValid(`${c}x`, Date.now(), db), false);
  });
});

test("ログイン無しで開ける道: ログイン・MCP・セッション用の取り出し口だけ", () => {
  for (const p of ["/login", "/api/login", "/api/mcp", "/api/agent/pending", "/api/agent/recordings/12", "/sw.js", "/manifest.webmanifest"]) assert.ok(PUBLIC_PATH.test(p), p);
  for (const p of ["/", "/history", "/api/recordings/12", "/api/agent/recordings/12x", "/api/agent/other", "/api/days/2026-10-16/submit", "/api/push"]) assert.ok(!PUBLIC_PATH.test(p), p);
});
