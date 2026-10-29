/** #382 お返し帳(lib/okaeshi・/api/okaeshi) */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { bookForAi, AI_BOOKS } from "../lib/okaeshi/access";
import { setupOkaeshi } from "../lib/okaeshi/schema";
import { addRecord, getRecord, listPeople, listRecords, parseAmount, updateRecord } from "../lib/okaeshi/store";
import { GET as listRoute, POST as addRoute } from "../app/api/okaeshi/route";
import { DELETE as deleteRoute, PATCH as patchRoute } from "../app/api/okaeshi/[id]/route";

const TODAY = "2026-10-29";
const clear = () => getDb().run(sql`DELETE FROM okaeshi_records`);
const add = (o: Record<string, unknown>, book: "private" | "business" = "private") => addRecord(book, { person: "田中さん", what: "お菓子", ...o }, "human", TODAY);

test("金額の目安を円の数に読む。読めない書き方は undefined、空は null", () => {
  for (const [v, n] of [["3000", 3000], ["3,000", 3000], ["３０００", 3000], ["3000円", 3000], ["¥1,200", 1200], [" 500 ", 500], [0, 0], [5000, 5000], ["10000000", 10_000_000]] as const)
    assert.equal(parseAmount(v), n, String(v));
  for (const v of [undefined, null, "", " ", "円"]) assert.equal(parseAmount(v), null, String(v));
  for (const v of ["3千", "2万円", "-500", "1.5", "約3000", 1.5, -1, 10_000_001, "10000001", true]) assert.equal(parseAmount(v), undefined, String(v));
});

test("足す: 日付は今日、種類は物、もらった物のお返しは「要る」。返した物を書けば「済み」", () => {
  clear();
  const r = add({});
  assert.equal(r.date, TODAY);
  assert.equal(r.kind, "item");
  assert.equal(r.direction, "received");
  assert.equal(r.returnState, "needed");
  assert.equal(r.book, "private");
  assert.equal(r.amount, null);
  assert.equal(add({ amount: "3,000" }).amount, 3000);
  assert.equal(add({ what: "5000円のお菓子", memo: "お返しは¥3000くらい" }).what, "5000円のお菓子", "文の中の金額も残せる");
  assert.equal(add({ returnWhat: "お茶" }).returnState, "done");
  assert.equal(add({ returnState: "none" }).returnState, "none");
  // こちらからした物には、お返しの欄を持たせない
  const g = add({ direction: "given", returnState: "needed", returnWhat: "x" });
  assert.equal(g.returnState, null);
  assert.equal(g.returnWhat, null);
});

test("足す: 誰・何をが無い物、読めない金額の目安、形の違う日付、長すぎる文は断る", () => {
  assert.throws(() => add({ person: " " }), /誰から\(誰へ\)かを書いて/);
  assert.throws(() => add({ what: undefined }), /何をもらったか/);
  assert.throws(() => add({ amount: "3千" }), /金額の目安は円の数字で/);
  assert.throws(() => add({ amount: -1 }), /金額の目安は円の数字で/);
  assert.throws(() => add({ date: "10/29" }), /YYYY-MM-DD/);
  assert.throws(() => add({ date: "2026-13-45" }), /YYYY-MM-DD/);
  assert.throws(() => add({ person: "あ".repeat(61) }), /60字まで/);
  assert.throws(() => add({ kind: "money" }), /種類が読めません/);
  assert.throws(() => addRecord("shared" as "private", { person: "a", what: "b" }, "human", TODAY), /札が読めません/);
});

test("直す: 自分の冊の記録だけ。返した物を書けば「済み」、こちらからに変えるとお返しの欄を消す", () => {
  clear();
  const r = add({});
  assert.throws(() => updateRecord(r.id, { what: "x" }, { book: "business" }), /見つかりません/, "ほかの冊の記録は無い物として扱う");
  assert.equal(getRecord(r.id, "business"), null);
  const done = updateRecord(r.id, { returnWhat: "タオル", returnedOn: "2026-11-01" }, { book: "private" });
  assert.equal(done.returnState, "done");
  assert.equal(done.returnWhat, "タオル");
  assert.equal(done.what, "お菓子", "送っていない欄は変えない");
  const given = updateRecord(r.id, { direction: "given" });
  assert.equal(given.returnState, null);
  assert.equal(given.returnWhat, null);
  const back = updateRecord(r.id, { direction: "received" });
  assert.equal(back.returnState, "needed", "もらったに戻したら、お返しは「要る」から");
  assert.equal(updateRecord(r.id, {}, { moveTo: "business" }).book, "business");
  assert.equal(updateRecord(r.id, { amount: "1,500" }).amount, 1500);
  assert.equal(updateRecord(r.id, { memo: "x" }).amount, 1500, "送っていない金額の目安は変えない");
  assert.equal(updateRecord(r.id, { amount: "" }).amount, null, "空にすると消す");
});

test("一覧: 新しい順。札・人・お返しが要る物で絞り、人ごとの数を出す", () => {
  clear();
  add({ date: "2026-10-01", person: "田中さん", what: "お菓子" });
  add({ date: "2026-10-20", person: "佐藤さん", what: "引っ越しの手伝い", kind: "help" });
  add({ date: "2026-10-20", person: "田中さん", what: "紹介", returnState: "none" }, "business");
  add({ date: "2026-10-25", person: "田中さん", what: "お茶", direction: "given" });
  add({ date: "2026-09-30", person: "山田さん", what: "お祝い", returnWhat: "お返しの品" });
  assert.deepEqual(listRecords().map((r) => r.what), ["お茶", "紹介", "引っ越しの手伝い", "お菓子", "お祝い"], "日付の新しい順、同じ日は足した順の新しい方から");
  assert.deepEqual(listRecords({ book: "private" }).map((r) => r.what), ["お茶", "引っ越しの手伝い", "お菓子", "お祝い"]);
  assert.deepEqual(listRecords({ needsReturn: true }).map((r) => r.what), ["引っ越しの手伝い", "お菓子"], "済み・要らない・こちらからは出さない");
  assert.deepEqual(listRecords({ person: "田中さん", book: "private" }).map((r) => r.what), ["お茶", "お菓子"]);
  assert.equal(listRecords({ limit: 1 }).length, 1);
  assert.deepEqual(listPeople("private"), [
    { name: "田中さん", received: 1, given: 1, needed: 1, last: "2026-10-25" },
    { name: "佐藤さん", received: 1, given: 0, needed: 1, last: "2026-10-20" },
    { name: "山田さん", received: 1, given: 0, needed: 0, last: "2026-09-30" },
  ]);
  assert.equal(listPeople().find((p) => p.name === "田中さん")?.received, 2, "札を絞らなければ両方の冊を数える");
});

test("AIが使える冊: プライベートAIは私用、事業AIは事業。ほかのAIと人間は使えない", () => {
  assert.equal(bookForAi("ai:claude-code:private"), "private");
  assert.equal(bookForAi("ai:claude-code:haruki"), "business");
  assert.equal(bookForAi("ai:claude-code:app-dev"), null);
  assert.equal(bookForAi("ai:unknown"), null);
  assert.equal(bookForAi("human"), null);
  assert.deepEqual(Object.values(AI_BOOKS).sort(), ["business", "private"]);
});

test("表: v164 の表(金額の目安の欄が無い)に欄を足し、2回目は何もしない", () => {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE okaeshi_records (id INTEGER PRIMARY KEY AUTOINCREMENT, book TEXT NOT NULL, direction TEXT NOT NULL DEFAULT 'received', date TEXT NOT NULL, person TEXT NOT NULL, what TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'item', occasion TEXT, return_state TEXT, return_what TEXT, returned_on TEXT, memo TEXT, created_at TEXT NOT NULL, created_by TEXT NOT NULL, updated_at TEXT NOT NULL)");
  db.exec("INSERT INTO okaeshi_records (book, date, person, what, created_at, created_by, updated_at) VALUES ('private', '2026-10-29', '田中さん', 'お菓子', 'x', 'human', 'x')");
  setupOkaeshi(db);
  setupOkaeshi(db);
  const cols = (db.prepare("PRAGMA table_info(okaeshi_records)").all() as { name: string }[]).map((c) => c.name);
  assert.equal(cols.filter((c) => c === "amount").length, 1);
  assert.deepEqual(db.prepare("SELECT what, amount FROM okaeshi_records").get(), { what: "お菓子", amount: null }, "前の記録は残る");
  db.close();
});

test("画面の口は人間だけ。足す・直す・消す。札の無い物や読めない金額の目安は断る", async () => {
  clear();
  const req = (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) =>
    new NextRequest(`http://localhost${url}`, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const ctx = (id: number | string) => ({ params: Promise.resolve({ id: String(id) }) });
  const created = await addRoute(req("POST", "/api/okaeshi", { book: "business", person: "鈴木さん", what: "取引先の紹介", kind: "help", amount: "5,000" }));
  assert.equal(created.status, 200);
  const rec = ((await created.json()) as { record: { id: number; book: string; createdBy: string; amount: number } }).record;
  assert.equal(rec.book, "business");
  assert.equal(rec.amount, 5000);
  assert.equal(rec.createdBy, "human");
  assert.equal((await addRoute(req("POST", "/api/okaeshi", { person: "a", what: "b" }))).status, 400, "札が要る");
  assert.equal((await addRoute(req("POST", "/api/okaeshi", { book: "private", person: "a", what: "b", amount: "3千" }))).status, 400);
  const listed = (await (await listRoute(req("GET", "/api/okaeshi?book=business&needs=1"))).json()) as { records: unknown[]; people: { name: string }[] };
  assert.equal(listed.records.length, 1);
  assert.equal(listed.people[0].name, "鈴木さん");
  const patched = await patchRoute(req("PATCH", `/api/okaeshi/${rec.id}`, { returnWhat: "お礼の手紙" }), ctx(rec.id));
  assert.equal(((await patched.json()) as { record: { returnState: string } }).record.returnState, "done");
  assert.equal((await patchRoute(req("PATCH", "/api/okaeshi/99999", { what: "x" }), ctx(99999))).status, 404);
  assert.equal((await patchRoute(req("PATCH", "/api/okaeshi/abc", { what: "x" }), ctx("abc"))).status, 404);
  process.env.API_TOKEN = "ok-382-route";
  try {
    const ai = { authorization: "Bearer ok-382-route", "x-actor-id": "claude-code:private" };
    assert.equal((await listRoute(req("GET", "/api/okaeshi", undefined, ai))).status, 403, "AIは画面の口を使えない");
    assert.equal((await addRoute(req("POST", "/api/okaeshi", { book: "private", person: "a", what: "b" }, ai))).status, 403);
    assert.equal((await deleteRoute(req("DELETE", `/api/okaeshi/${rec.id}`, undefined, ai), ctx(rec.id))).status, 403);
  } finally {
    delete process.env.API_TOKEN;
  }
  assert.equal((await deleteRoute(req("DELETE", `/api/okaeshi/${rec.id}`), ctx(rec.id))).status, 200);
  assert.equal(getRecord(rec.id), null);
  assert.equal((await deleteRoute(req("DELETE", `/api/okaeshi/${rec.id}`), ctx(rec.id))).status, 404);
});
