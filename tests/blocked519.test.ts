/** #519 見張り(scripts/queue-check.mjs)は、前提待ち(blockedBy)の差し戻しと委任を数えない */
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { execFile } from "node:child_process";

const ROOT = path.resolve(__dirname, "..");
const ME = "claude-code:bb519";

/** start_session の結果だけを返す偽のサーバーを立て、queue-check.mjs を1回動かす */
async function check(view: Record<string, unknown>): Promise<{ code: number; out: { items: { bucket: string; seq: number }[]; skipped: { bucket: string; seq: number; reason?: string }[] } }> {
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d)).on("end", () => {
      const msg = JSON.parse(body);
      const result = msg.method === "initialize" ? {} : { content: [{ type: "text", text: JSON.stringify(view) }] };
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    return await new Promise((resolve) =>
      execFile(
        "node",
        [path.join(ROOT, "scripts/queue-check.mjs")],
        { env: { NODE_ENV: "test", PATH: process.env.PATH, TODO_URL: url, TODO_API_TOKEN: "t", TODO_ACTOR: ME } },
        (err: { code?: unknown } | null, stdout: string) => resolve({ code: err ? Number(err.code) : 0, out: JSON.parse(stdout) })
      )
    );
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
}

const rej = (seq: number, extra: Record<string, unknown> = {}) => ({ task: { seq, title: `t${seq}` }, ...extra });
const del = (seq: number, extra: Record<string, unknown> = {}) => ({ seq, title: `t${seq}`, assigneeId: ME, ...extra });

test("前提待ちの差し戻し・委任は数えず、skipped に blocked として残す。人間が書いた差し戻しは数える", async () => {
  const { code, out } = await check({
    inProgress: [],
    rejected: [rej(1, { blockedBy: [9] }), rej(2, { blockedBy: [9], humanCommentAt: "2026-11-05T14:00:00.000Z" }), rej(3), rej(6, { blockedBy: [] })],
    answered: [rej(7, { blockedBy: [9] })],
    needsResponse: [],
    delegatedTodo: [del(4, { blockedBy: [9] }), del(5), del(8, { assigneeId: "claude-code:other", blockedBy: [9] })],
  });
  assert.equal(code, 10);
  assert.deepEqual(out.items.map((i) => `${i.bucket}:${i.seq}`), ["rejected:2", "rejected:3", "rejected:6", "answered:7", "delegatedTodo:5"]);
  assert.deepEqual(
    out.skipped.map((s) => `${s.bucket}:${s.seq}:${s.reason}`),
    ["rejected:1:blocked", "delegatedTodo:4:blocked", "delegatedTodo:8:other"],
    "前提待ちは blocked、ほかの担当は other(前提待ちでも other が先)"
  );
});

test("前提待ちしか無ければ、対応なし(終了コード 0)", async () => {
  const { code, out } = await check({ inProgress: [], rejected: [rej(1, { blockedBy: [9] })], answered: [], needsResponse: [], delegatedTodo: [del(4, { blockedBy: [9] })] });
  assert.equal(code, 0);
  assert.deepEqual(out.items, []);
});

test("秘書の問い(#1754)があれば起こす。問いが無ければ、何も足さない", async () => {
  const empty = { inProgress: [], rejected: [], answered: [], needsResponse: [], delegatedTodo: [] };
  const { code, out } = await check({ ...empty, consults: [{ id: 3, seq: 12, title: "棚を作る", question: "何で止まっていますか", askedAt: "2026-12-27T08:00:00.000Z" }] });
  assert.equal(code, 10);
  assert.deepEqual(out.items.map((i) => `${i.bucket}:${i.seq}`), ["consults:12"]);
  assert.equal((await check(empty)).code, 0);
});
