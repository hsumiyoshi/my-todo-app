/**
 * #906 の B2: 本番に出すスクリプト(scripts/deploy-fly.sh)が、fly deploy の失敗を飲み込み、
 * 前の版が動いたままでも確認が全部 OK になっていた。
 * - fly deploy が失敗したら止める / 動いている画像の名前(タグ)が vNNN かを確かめる / --rollback で前の版へ戻す
 * 本物の Fly には触らない。fly を作り物に差し替え、確かめの先も手元の作り物のサーバーに向ける
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";

const ROOT = path.resolve(__dirname, "..");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deploy906-"));
// 作り物の fly。deploy は STUB_DEPLOY_FAIL で失敗、status は STUB_TAG の版が動いていると答える
fs.writeFileSync(
  path.join(dir, "fly"),
  `#!/bin/bash
case "$1" in
  deploy) if [[ -n "\${STUB_DEPLOY_FAIL:-}" ]]; then echo "Error: boom from stub"; exit 1; fi; echo "Visit your newly deployed app at x";;
  status) echo "{\\"Machines\\":[{\\"state\\":\\"started\\",\\"image_ref\\":{\\"repository\\":\\"sumiyoshi-todo\\",\\"tag\\":\\"\${STUB_TAG:-}\\"}},{\\"state\\":\\"stopped\\",\\"image_ref\\":{\\"repository\\":\\"sumiyoshi-todo\\",\\"tag\\":\\"v1\\"}}]}";;
  *) exit 0;;
esac
`,
  { mode: 0o755 }
);

let server: http.Server;
let base = "";
before(async () => {
  server = http.createServer((req, res) => res.writeHead(req.url === "/login" ? 200 : 404).end("x"));
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => {
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const run = (args: string[], env: Record<string, string>) =>
  new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
    const p = spawn("bash", [path.join(ROOT, "scripts/deploy-fly.sh"), ...args], {
      env: { PATH: `${dir}:${process.env.PATH}`, HOME: dir, DEPLOY_BASE: base, ...env } as unknown as NodeJS.ProcessEnv,
    });
    let out = "";
    let err = "";
    p.stdout.on("data", (d: Buffer) => (out += d));
    p.stderr.on("data", (d: Buffer) => (err += d));
    p.on("close", (code: number | null) => resolve({ code, out, err }));
  });

test("fly deploy が失敗したら、止めて失敗を返す(前は飲み込んでいた)", async () => {
  const r = await run(["--rollback", "v10"], { STUB_DEPLOY_FAIL: "1", STUB_TAG: "v10" });
  assert.equal(r.code, 1);
  assert.match(r.err, /NG fly deploy が失敗しました/);
  assert.match(r.err, /boom from stub/, "失敗の中身を見せる");
  assert.doesNotMatch(r.out, /OK GET/, "確かめまで進まない");
});

test("動いている版が違えば、止めて失敗を返す", async () => {
  const r = await run(["--rollback", "v10"], { STUB_TAG: "v9" });
  assert.equal(r.code, 1);
  assert.match(r.err, /NG 動いている版が v9 です\(期待 v10\)/);
});

test("動いている版が合えば、OK と出して確かめへ進む。止まっているマシンは見ない", async () => {
  const r = await run(["--rollback", "v10"], { STUB_TAG: "v10" });
  assert.match(r.out, /OK 動いている版: v10/);
  assert.match(r.out, /OK GET \/login: 200/, "確かめ(check)まで進む");
});

test("版の形でなければ受け付けない", async () => {
  const r = await run(["--rollback", "10"], {});
  assert.equal(r.code, 2);
  assert.match(r.err, /使い方/);
});
