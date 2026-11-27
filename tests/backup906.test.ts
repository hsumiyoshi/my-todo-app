/**
 * #906 の B3: 週1回のバックアップが止まっても、気づけなかった。
 * - 最後に暗号化したバックアップを渡してから8日以上たてば、朝のリマインドに1行出す
 * - GitHub の backup は、鍵が無い時に失敗にする(前は警告だけで「成功」になった)
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { backupStaleLine, lastBackupAt } from "../lib/backupWatch";
import { recordEvent } from "../lib/security";

const ON = { BACKUP_AGE_RECIPIENT: "age1example" };
const NOW = new Date("2031-03-20T00:00:00Z");
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000);

test("バックアップを使っていない所(公開鍵が無い)では出さない", () => {
  assert.equal(backupStaleLine(NOW, {}), null);
});

test("記録が無ければ、無いと出す", () => {
  assert.equal(lastBackupAt(), null);
  assert.match(backupStaleLine(NOW, ON) ?? "", /取った記録がありません/);
});

test("7日までは出さない。8日たてば、日数と最後の日を出す", () => {
  recordEvent("backup", { actor: "backup" }, daysAgo(9));
  assert.equal(backupStaleLine(NOW, ON), "💾 バックアップが9日取れていません(最後は 3/11)。GitHub の backup の実行を確かめてください");
  recordEvent("backup", { actor: "backup" }, daysAgo(8));
  assert.match(backupStaleLine(NOW, ON) ?? "", /8日取れていません/, "ちょうど8日も出す");
  recordEvent("backup", { actor: "backup" }, daysAgo(7.9));
  assert.equal(backupStaleLine(NOW, ON), null, "8日に満たなければ出さない");
});

test("ほかの種類の記録は、バックアップに数えない", () => {
  recordEvent("export", { actor: "human" }, NOW);
  assert.equal(lastBackupAt(), daysAgo(7.9).toISOString());
});

test("朝のリマインドに、この1行を足す", () => {
  const job = fs.readFileSync(path.join(__dirname, "../lib/reminderJob.ts"), "utf8");
  assert.match(job, /const backup = backupStaleLine\(\);\n\s+if \(backup\) lines\.push\(backup\);/);
});

test("GitHub の backup は、鍵が無い時に失敗にする", () => {
  const wf = fs.readFileSync(path.join(__dirname, "../.github/workflows/backup.yml"), "utf8");
  const line = wf.split("\n").find((l) => l.includes('if [ -z "$TOKEN" ]')) ?? "";
  assert.match(line, /exit 1/);
  assert.doesNotMatch(line, /exit 0/);
});
