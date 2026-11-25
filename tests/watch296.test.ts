/**
 * #296: 差し戻しの欄に出たままのタスクへ人間がコメントしても、1分見張りが起きなかった。
 * #269 で、回答の後に人間が2件書いたが、事業AIは気づかなかった(見張りは欄と番号だけを比べていた)。
 * 欄の項目に人間の最新の発言の時刻を添え、見張りはその時刻も比べる
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { tempDir } from "./tmpdir";
import { addComment, completeTask, createTask, reviewTask, updateTask } from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";
import { sessionView } from "../lib/aiView";

const ME = "claude-code:biz";
const AI = `ai:${ME}`;
// 同じミリ秒に並ぶと前後が決まらないので、少し待つ
const tick = () => {
  const end = Date.now() + 3;
  while (Date.now() < end);
};
const find = (id: string) => {
  const b = sessionView(AI).buckets as Record<string, { id: string; detail?: Record<string, unknown> }[]>;
  for (const [name, list] of Object.entries(b)) {
    const hit = list.find((i) => i.id === id);
    if (hit) return { bucket: name, detail: hit.detail ?? {} };
  }
  return null;
};
const heard = (d: Record<string, unknown>) =>
  [d.humanCommentAt, d.answeredAt, d.commentAt].filter((x): x is string => typeof x === "string").sort().pop();

test("#269 の順(差し戻し→質問→回答→コメント2件)で、欄は変わらず、人間の最新の発言の時刻が進む", () => {
  const t = createTask({ title: "R296 見積もりの見直し", status: "todo", assigneeType: "ai", assigneeId: ME }, "human");
  updateTask(t.id, { status: "doing" }, AI);
  completeTask(t.id, "見積もりを出した", AI);
  tick();
  reviewTask(t.id, "reject", "単価の根拠が無い", "human");
  updateTask(t.id, { status: "doing" }, AI);
  const q = askQuestion(t.id, "単価は去年の表で良い?", ["はい", "いいえ"], AI);
  tick();
  answerQuestion(q.id, "はい", "human");
  const answered = find(t.id);
  assert.ok(answered, "回答の後はAIの欄に出る");
  const atAnswer = heard(answered.detail);
  assert.ok(atAnswer, "回答の時刻が付く");

  tick();
  addComment(t.id, "去年の表は共有フォルダにある", "human");
  const one = find(t.id);
  assert.equal(one?.bucket, answered.bucket, "コメントでは欄が変わらない(見張りが欄と番号だけ比べると気づかない)");
  assert.equal(one?.detail.humanComment, "去年の表は共有フォルダにある");
  assert.ok(heard(one!.detail)! > atAnswer!, "1件目のコメントで時刻が進む");

  tick();
  addComment(t.id, "税込みで出して", "human");
  const two = find(t.id);
  assert.equal(two?.bucket, answered.bucket);
  assert.deepEqual(two?.detail.humanComments, ["去年の表は共有フォルダにある", "税込みで出して"]);
  assert.ok(heard(two!.detail)! > heard(one!.detail)!, "2件目のコメントでも時刻が進む");

  // AIが返すと、人間の発言は「AIの後」でなくなり、時刻は消える
  tick();
  addComment(t.id, "受け取りました。税込みで出し直します", AI);
  assert.equal(heard(find(t.id)?.detail ?? {}), undefined);
});

// ── 見張り(scripts/queue-watch.sh → queue-check.mjs)を、偽の MCP サーバーへ向けて動かす ──

const ROOT = path.resolve(__dirname, "..");
type Item = { seq: number; at?: string };

/** start_session の結果だけを返す偽のサーバー。view は呼ぶたびに差し替える */
async function fakeServer() {
  let view: Record<string, unknown> = {};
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
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}`,
    set: (rejected: Item[], delegated: number[] = []) => {
      view = {
        inProgress: [],
        rejected: rejected.map((r) => ({ task: { seq: r.seq, title: `t${r.seq}` }, ...(r.at ? { humanCommentAt: r.at } : {}) })),
        answered: [],
        needsResponse: [],
        delegatedTodo: delegated.map((seq) => ({ seq, title: `t${seq}`, assigneeId: ME })),
      };
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

const dir = tempDir("watch296-");
const STATE = path.join(dir, "last");

/** 見張りを1周だけ回し、終了コードと控えを返す(起きなければ 0) */
function watchOnce(url: string): Promise<{ code: number; state: string }> {
  return new Promise((resolve) => {
    execFile(
      "bash",
      [path.join(ROOT, "scripts/queue-watch.sh")],
      {
        env: {
          NODE_ENV: "test",
          PATH: process.env.PATH,
          TODO_URL: url,
          TODO_API_TOKEN: "t",
          TODO_ACTOR: ME,
          STATE,
          LOG: path.join(dir, "log"),
          // 秒の境目のすぐ前に始まると、1秒の上限では1回も確かめずに終わる(date +%s は秒で数える。CI で落ちた)。
          // 2秒なら最初の1回は必ず確かめる
          LIMIT_SEC: "2",
          INTERVAL_SEC: "1",
        },
      },
      (err: { code?: unknown } | null) => resolve({ code: err ? Number(err.code) : 0, state: fs.readFileSync(STATE, "utf8") })
    );
  });
}

test("見張りは、同じ差し戻しへの新しいコメントで起き、AIが返して時刻が消えただけでは起きない", async () => {
  const s = await fakeServer();
  try {
    fs.writeFileSync(STATE, "");
    s.set([{ seq: 269, at: "2026-10-18T07:22:00.000Z" }], [297]);
    assert.equal((await watchOnce(s.url)).code, 10, "初めて見た物で起きる");
    assert.equal((await watchOnce(s.url)).code, 0, "同じなら起きない");

    s.set([{ seq: 269, at: "2026-10-18T09:46:00.000Z" }], [297]);
    const woke = await watchOnce(s.url);
    assert.equal(woke.code, 10, "同じ欄・番号でも、人間の発言が新しければ起きる(#296)");
    assert.equal(woke.state, "delegatedTodo:297,rejected:269@2026-10-18T09:46:00.000Z");

    s.set([{ seq: 269, at: "2026-10-18T11:17:00.000Z" }], [297]);
    assert.equal((await watchOnce(s.url)).code, 10, "2件目のコメントでも起きる");

    s.set([{ seq: 269 }], [297]);
    assert.equal((await watchOnce(s.url)).code, 0, "AIが返して時刻が消えただけでは起きない");
    s.set([{ seq: 269, at: "2026-10-18T12:00:00.000Z" }], [297]);
    assert.equal((await watchOnce(s.url)).code, 10, "その後に人間がまた書けば起きる");

    s.set([], [297]);
    assert.equal((await watchOnce(s.url)).code, 0, "減っただけでは起きない");
  } finally {
    await s.close();
  }
});

// ── #821: 確かめる失敗が続いたら、見張りは止まる(鍵の誤りで2時間失敗し続けない) ──

/** start_session を呼ぶたびに、fail(n) が true なら 500 を返す偽のサーバー(n は1から数える) */
async function flakyServer(fail: (n: number) => boolean) {
  let n = 0;
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d)).on("end", () => {
      const msg = JSON.parse(body);
      if (msg.method !== "initialize" && fail(++n)) {
        res.statusCode = 500;
        return res.end("down");
      }
      const view = { inProgress: [], rejected: [], answered: [], needsResponse: [], delegatedTodo: [] };
      const result = msg.method === "initialize" ? {} : { content: [{ type: "text", text: JSON.stringify(view) }] };
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}`, calls: () => n, close: () => new Promise<void>((r) => server.close(() => r())) };
}

function watchUntil(url: string, extra: Record<string, string>): Promise<{ code: number; out: string; log: string }> {
  const log = path.join(dir, `log821-${Math.random().toString(36).slice(2)}`);
  return new Promise((resolve) => {
    execFile(
      "bash",
      [path.join(ROOT, "scripts/queue-watch.sh")],
      { env: { NODE_ENV: "test", PATH: process.env.PATH, TODO_URL: url, TODO_API_TOKEN: "t", TODO_ACTOR: ME, STATE, LOG: log, INTERVAL_SEC: "1", ...extra } },
      (err: { code?: unknown } | null, stdout: string) =>
        resolve({ code: err ? Number(err.code) : 0, out: stdout, log: fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "" })
    );
  });
}

test("#821: 読めない失敗が FAIL_MAX 回続くと、30 で止まる。記録に止めた事を残す", async () => {
  const s = await flakyServer(() => true);
  try {
    const r = await watchUntil(s.url, { FAIL_MAX: "2", LIMIT_SEC: "20" });
    assert.equal(r.code, 30);
    assert.equal(s.calls(), 2, "2回目の失敗で止まる");
    assert.match(r.log, /stop failed=2/);
    assert.equal(JSON.parse(r.out.trim()).status, "error", "最後の失敗を出す");
  } finally {
    await s.close();
  }
});

test("#821: 間に読めた回があれば、失敗の数は0に戻る(続いた失敗だけを数える)", async () => {
  // 失敗・成功・失敗・成功…。0に戻さないと、2回目の失敗で止まる
  const s = await flakyServer((n) => n % 2 === 1);
  try {
    const r = await watchUntil(s.url, { FAIL_MAX: "2", LIMIT_SEC: "4" });
    assert.equal(r.code, 0, r.log);
    assert.ok(s.calls() >= 3, `3回以上確かめる(${s.calls()}回)`);
    assert.doesNotMatch(r.log, /stop/);
  } finally {
    await s.close();
  }
});
