/**
 * テストの使い捨てフォルダ。テストのプロセスが終わる時に、作ったフォルダを消す。
 * 消さずにいた頃は、変異テストを回すたびに /tmp に溜まった。
 * 11/9 には約9万個・25GB になり、ディスクが一杯で本番への反映が止まった
 * node --test はテストのファイルごとに子プロセスで動くので、ファイルごとに消える
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const made: string[] = [];

process.on("exit", () => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

/** os.tmpdir() の下に、prefix で始まるフォルダを作る。プロセスの終わりに消える */
export function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
}
