/** テストの使い捨てフォルダは、テストのプロセスが終わると消える(11/9 に /tmp が25GBで一杯になり、本番への反映が止まった) */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..");

/** setup を読み込むだけの子プロセスを動かし、作った台帳のフォルダを返す */
function runChild(code: string): string {
  const out = execFileSync(process.execPath, ["--import", "tsx", "-e", code], { cwd: ROOT, encoding: "utf8" });
  return out.trim();
}

test("setup が作った台帳のフォルダは、プロセスの終わりに消える", () => {
  const dir = runChild(`require("./tests/setup.ts"); const p = require("node:path"); const fs = require("node:fs"); fs.writeFileSync(process.env.DATABASE_PATH, "x"); console.log(p.dirname(process.env.DATABASE_PATH));`);
  assert.match(path.basename(dir), /^todo-test-/);
  assert.equal(fs.existsSync(dir), false, dir);
});

test("テストが失敗で終わっても、tempDir のフォルダは消える", () => {
  let dir = "";
  try {
    runChild(`const { tempDir } = require("./tests/tmpdir.ts"); const d = tempDir("tmpdir-fail-"); require("node:fs").writeFileSync(d + "/a", "x"); console.log(d); process.exitCode = 1;`);
  } catch (e) {
    dir = String((e as { stdout?: string }).stdout ?? "").trim();
  }
  assert.match(path.basename(dir), /^tmpdir-fail-/);
  assert.equal(fs.existsSync(dir), false, dir);
});
