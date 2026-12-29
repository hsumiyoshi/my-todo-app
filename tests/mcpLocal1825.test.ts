/**
 * #1825: 手元の my-todo を Claude Desktop につなぐ scripts/mcp-local.mjs。
 * 偽の my-todo を立て、標準入力の1行が /api/mcp へ渡り、返事が1行ずつ戻る事を確かめる。本物の my-todo とは scripts/e2e/lv1825.mjs でつなぐ
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test } from "node:test";

const SCRIPT = join(import.meta.dirname, "../scripts/mcp-local.mjs");
interface Got {
  url: string;
  headers: IncomingHttpHeaders;
  body: { method: string };
}

/** 標準入力に lines を書いて閉じ、終わるまでに出た物を返す */
async function run(lines: unknown[], env: Record<string, string>) {
  // .env.local がある手元でも同じ結果になるように、鍵と住所はいつも渡す
  const p = spawn(process.execPath, [SCRIPT], { env: { NODE_ENV: "test", PATH: process.env.PATH, TODO_ACTOR: "", ...env } });
  let out = "";
  let err = "";
  p.stdout.on("data", (d) => (out += d));
  p.stderr.on("data", (d) => (err += d));
  p.stdin.on("error", () => {});
  p.stdin.end(lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
  const code = await new Promise<number | null>((r) => p.on("close", r));
  return { code, err, out: out.split("\n").filter(Boolean).map((l) => JSON.parse(l) as { id?: number; result?: { protocolVersion?: string; n?: number }; error?: { message: string }; method?: string }) };
}

async function fake(status = 200) {
  const got: Got[] = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const body = JSON.parse(raw) as { id?: number; method: string };
    got.push({ url: req.url!, headers: req.headers, body });
    if (status !== 200) return res.writeHead(status).end("いいえ");
    if (body.id === undefined) return res.writeHead(202).end();
    if (body.method === "initialize") {
      // 初めの返事が遅くても、次の送りは待つ
      await new Promise((r) => setTimeout(r, 100));
      res.writeHead(200, { "content-type": "text/event-stream", "mcp-session-id": "s1" });
      return res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/message" })}\n\nevent: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-06-18" } })}\n\n`);
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { n: 7 } }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { got, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}
const rpc = (method: string, id?: number) => ({ jsonrpc: "2.0", ...(id === undefined ? {} : { id }), method });

test("届いた行を手元の my-todo へ渡し、返事を1行ずつ戻す。鍵・名前・版の番号を付ける", async () => {
  const f = await fake();
  const r = await run([rpc("initialize", 1), rpc("notifications/initialized"), rpc("tools/list", 2)], { TODO_URL: `${f.url}/`, TODO_API_TOKEN: "k1" });
  f.close();
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.out.map((m) => m.id ?? m.method), ["notifications/message", 1, 2]);
  assert.equal(r.out[2].result?.n, 7);
  assert.deepEqual(f.got.map((g) => g.body.method).sort(), ["initialize", "notifications/initialized", "tools/list"]);
  assert.ok(f.got.every((g) => g.url === "/api/mcp" && g.headers.authorization === "Bearer k1" && g.headers["x-actor-id"] === "claude-desktop" && String(g.headers.accept).includes("text/event-stream")));
  // 初めのやり取りには番号が無く、後の送りには、決まった番号が付く
  assert.deepEqual([f.got[0].headers["mcp-protocol-version"], f.got[0].headers["mcp-session-id"]], [undefined, undefined]);
  assert.ok(f.got.slice(1).every((g) => g.headers["mcp-protocol-version"] === "2025-06-18" && g.headers["mcp-session-id"] === "s1"));
});

test("動いていない・鍵が違う・読めない返事の時は、何をすればよいかを返す。返事の要らない知らせには返さない", async () => {
  const f = await fake(401);
  const wrong = await run([rpc("initialize", 1), rpc("notifications/initialized")], { TODO_URL: f.url, TODO_API_TOKEN: "bad" });
  f.close();
  assert.equal(wrong.out.length, 1);
  assert.match(wrong.out[0].error!.message, /鍵が合いません/);
  assert.match(wrong.err, /鍵が合いません/);
  // 閉じた後の同じ住所は、つながらない
  const down = await run([rpc("tools/list", 5)], { TODO_URL: f.url, TODO_API_TOKEN: "k1" });
  assert.equal(down.out[0].id, 5);
  assert.match(down.out[0].error!.message, /動いていません/);
  const g = await fake(500);
  const broken = await run([rpc("tools/list", 6)], { TODO_URL: g.url, TODO_API_TOKEN: "k1" });
  g.close();
  assert.match(broken.out[0].error!.message, /読めませんでした\(500\)/);
});

test("鍵が無い・ほかのパソコンへ http でつなぐ・住所が読めない時は、始めずに訳を書く", async () => {
  const at = { TODO_URL: "http://localhost:1", API_TOKEN: "", TODO_API_TOKEN: "" };
  const none = await run([rpc("initialize", 1)], at);
  assert.deepEqual([none.code, none.out.length], [1, 0]);
  assert.match(none.err, /API_TOKEN/);
  const far = await run([rpc("initialize", 1)], { ...at, TODO_API_TOKEN: "k1", TODO_URL: "http://todo.example.com" });
  assert.equal(far.code, 1);
  assert.match(far.err, /https/);
  assert.equal((await run([], { ...at, TODO_API_TOKEN: "k1", TODO_URL: "://" })).code, 1);
  assert.equal((await run([], { ...at, TODO_API_TOKEN: "k1", TODO_URL: "https://todo.example.com" })).code, 0);
});
