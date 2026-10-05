/**
 * ユニットテストの準備。台帳ロジック(lib/)を、テストファイルごとの使い捨て SQLite で動かす。
 * lib を import する前に読み込むこと(getDb は最初の呼び出し時に DATABASE_PATH を読む)
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "todo-test-"));
process.env.DATABASE_PATH = path.join(dir, "test.db");
// 通知・ディスパッチを外へ出さない
delete process.env.VAPID_PUBLIC_KEY;
delete process.env.VAPID_PRIVATE_KEY;
delete process.env.DISPATCH_WEBHOOK_URL;
