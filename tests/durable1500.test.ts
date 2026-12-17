import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { tempDir } from "./tmpdir";
import { closeDb, getDb } from "../lib/db";
import { closeVoiceDb, getVoiceDb } from "../lib/voice/db";
import { closeLifelogDb, getLifelogDb } from "../lib/lifelog/db";
import { installShutdown, SHUTDOWN_GRACE_MS } from "../lib/shutdown";

// #1500: 反映でマシンが急に止まった時、「書けた」と返したコメントと質問が消えた。
// 1) 本番の起動のたびに WAL のファイルを開き直すと、better-sqlite3 の既定で書き込みがボリュームに届かない(synchronous=NORMAL)
// 2) 止める合図を受けても、開いている要求があると Next.js が終わらず、Fly がマシンごと急に止めていた

const dbs = [
  ["タスク", getDb, closeDb],
  ["聞き取り", getVoiceDb, closeVoiceDb],
  ["暮らしの記録", getLifelogDb, closeLifelogDb],
] as const;

test("#1500: 開き直した時も、書くたびにボリュームへ届ける(synchronous=FULL)", () => {
  for (const [name, get, close] of dbs) {
    get(); // 最初の起動: ファイルを作り、WAL にする
    close();
    const db = get(); // 次の起動: WAL のファイルを開き直す(本番の起動のたび)
    assert.equal(db.$client.pragma("journal_mode", { simple: true }), "wal", name);
    assert.equal(db.$client.pragma("synchronous", { simple: true }), 2, `${name}: FULL(2) のはず`);
    close();
    close(); // 2回閉じてもよい
    assert.equal(get().$client.open, true, `${name}: 閉じた後は開き直す`);
  }
});

test("#1500: 閉じると WAL を本体へ書き戻し、書いた物は開き直しても残る", () => {
  const db = getDb();
  db.$client.exec("CREATE TABLE IF NOT EXISTS t1500 (v TEXT)");
  db.$client.prepare("INSERT INTO t1500 (v) VALUES (?)").run("消えない");
  closeDb();
  const wal = `${process.env.DATABASE_PATH}-wal`;
  assert.equal(fs.existsSync(wal) ? fs.statSync(wal).size : 0, 0, "閉じた後の WAL は空");
  const again = getDb();
  assert.deepEqual(again.$client.prepare("SELECT v FROM t1500").all(), [{ v: "消えない" }]);
});

function fakeProc() {
  const proc = new EventEmitter();
  const timers: { fn: () => void; ms: number }[] = [];
  const exits: number[] = [];
  let closes = 0;
  return {
    proc,
    timers,
    exits,
    closes: () => closes,
    opts: {
      proc: proc as unknown as Parameters<typeof installShutdown>[0]["proc"],
      later: (fn: () => void, ms: number) => void timers.push({ fn, ms }),
      exit: (code: number) => void exits.push(code),
      closeDb: () => void closes++,
    },
  };
}

test("#1500: 止める合図を受けたら、待つのは2秒まで。Fly の次の合図(5秒後)より前に、閉じて終わる", () => {
  const f = fakeProc();
  installShutdown(f.opts);
  assert.equal(f.timers.length, 0, "合図の前は何もしない");
  f.proc.emit("SIGINT");
  f.proc.emit("SIGTERM"); // 重ねて届いても、時計は1つ
  assert.equal(f.timers.length, 1);
  assert.equal(f.timers[0].ms, SHUTDOWN_GRACE_MS);
  assert.ok(SHUTDOWN_GRACE_MS > 0 && SHUTDOWN_GRACE_MS < 5000, "Fly は SIGINT の5秒後に SIGTERM を送る");
  assert.equal(f.closes(), 0, "待つ間は閉じない(今の要求を返し終える)");
  f.timers[0].fn();
  assert.equal(f.closes(), 1);
  assert.deepEqual(f.exits, [0]);
  f.proc.emit("exit");
  assert.equal(f.closes(), 1, "終わる時にもう一度は閉じない");
});

test("#1500: SIGTERM だけでも止まり、Next.js が先に終わる時も閉じてから終わる", () => {
  const f = fakeProc();
  installShutdown(f.opts);
  f.proc.emit("SIGTERM");
  assert.equal(f.timers.length, 1);
  const g = fakeProc();
  installShutdown(g.opts);
  g.proc.emit("exit");
  assert.equal(g.closes(), 1, "Next.js が process.exit した時");
  assert.deepEqual(g.exits, []);
});

test("#1500: 閉じられなくても、終わる", () => {
  const f = fakeProc();
  const errors: unknown[] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => void errors.push(a);
  try {
    installShutdown({
      ...f.opts,
      closeDb: () => {
        throw new Error("閉じられない");
      },
    });
    f.proc.emit("SIGINT");
    f.timers[0].fn();
  } finally {
    console.error = orig;
  }
  assert.deepEqual(f.exits, [0]);
  assert.equal(errors.length, 1);
});

// 本物のプロセスで確かめる: 要求が開いたままだと、Next.js と同じ止め方(全部の要求が終わるまで待つ)では終わらない
const CHILD = `
import http from "node:http";
import { installShutdown } from ${JSON.stringify(path.resolve(__dirname, "../lib/shutdown.ts"))};
const server = http.createServer(() => {}); // 返さない要求(開いたまま)
// Next.js の止め方と同じ: 受け付けを止め、開いている要求が全部終わってから終わる
const cleanup = () => server.close(() => process.exit(0));
process.on("SIGINT", cleanup);
process.on("SIGTERM", cleanup);
if (process.env.WITH_SHUTDOWN) installShutdown({ graceMs: 300, closeDb: () => console.log("closed") });
server.listen(0, "127.0.0.1", () => console.log("port " + server.address().port));
`;

async function stopTime(withShutdown: boolean): Promise<{ ms: number; out: string; exited: boolean }> {
  const dir = tempDir("shutdown1500-");
  const file = path.join(dir, "child.mts");
  fs.writeFileSync(file, CHILD);
  const child = spawn(process.execPath, ["--import", "tsx", file], {
    env: { ...process.env, ...(withShutdown ? { WITH_SHUTDOWN: "1" } : {}) },
    stdio: ["ignore", "pipe", "inherit"],
  });
  let out = "";
  const port = await new Promise<number>((resolve, reject) => {
    child.stdout!.on("data", (d) => {
      out += String(d);
      const m = out.match(/port (\d+)/);
      if (m) resolve(Number(m[1]));
    });
    child.on("exit", () => reject(new Error(`起動できませんでした: ${out}`)));
  });
  // 要求を送り、返事を待ったまま開いておく(Fly の前に人間の画面が開いている時と同じ)
  const sock = net.connect(port, "127.0.0.1");
  await new Promise((r) => sock.once("connect", r));
  sock.write("GET / HTTP/1.1\r\nHost: x\r\n\r\n");
  await new Promise((r) => setTimeout(r, 100));
  const t0 = Date.now();
  child.kill("SIGINT");
  const exited = await new Promise<boolean>((resolve) => {
    const t = setTimeout(() => resolve(false), 2500);
    child.once("exit", () => {
      clearTimeout(t);
      resolve(true);
    });
  });
  const ms = Date.now() - t0;
  sock.destroy();
  if (!exited) child.kill("SIGKILL");
  return { ms, out, exited };
}

test("#1500: 本物のプロセス — 要求が開いたままでも、合図から待つ長さの後に閉じて終わる", async () => {
  const before = await stopTime(false);
  assert.equal(before.exited, false, "直す前の形: 要求が開いたままだと終わらない(本番では Fly が10秒でマシンごと止めた)");
  const after = await stopTime(true);
  assert.equal(after.exited, true, "直した形: 終わる");
  assert.ok(after.ms >= 250 && after.ms < 2000, `待つ長さ(300ms)の後に終わる: ${after.ms}ms`);
  assert.match(after.out, /closed/, "終わる前にデータベースを閉じる");
});
