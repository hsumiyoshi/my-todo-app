/**
 * ユニットテストの準備。台帳ロジック(lib/)を、テストファイルごとの使い捨て SQLite で動かす。
 * lib を import する前に読み込むこと(getDb は最初の呼び出し時に DATABASE_PATH を読む)
 */
import path from "node:path";
import { tempDir } from "./tmpdir";

const dir = tempDir("todo-test-");
process.env.DATABASE_PATH = path.join(dir, "test.db");
// 夜の決まり(#1748)は、流す時刻で結果が変わるので外しておく。確かめる試験は、自分で消す
process.env.NIGHT_HOLD = "off";
// 通知・ディスパッチを外へ出さない
delete process.env.VAPID_PUBLIC_KEY;
delete process.env.VAPID_PRIVATE_KEY;
delete process.env.DISPATCH_WEBHOOK_URL;
