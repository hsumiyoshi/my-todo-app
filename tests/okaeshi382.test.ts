/** #382 お返し帳(lib/okaeshi・/api/okaeshi)と、AIの名前に結び付けた鍵の見分け(lib/auth.ts の apiIdentity) */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { apiIdentity } from "../lib/auth";
import { issueToken } from "../lib/tokens";
import { bookForAi, AI_BOOKS } from "../lib/okaeshi/access";
import { addRecord, containsAmount, getRecord, listPeople, listRecords, updateRecord } from "../lib/okaeshi/store";
import { GET as listRoute, POST as addRoute } from "../app/api/okaeshi/route";
import { DELETE as deleteRoute, PATCH as patchRoute } from "../app/api/okaeshi/[id]/route";

const TODAY = "2026-10-29";
const clear = () => getDb().run(sql`DELETE FROM okaeshi_records`);
const add = (o: Record<string, unknown>, book: "private" | "business" = "private") => addRecord(book, { person: "田中さん", what: "お菓子", ...o }, "human", TODAY);

test("金額らしい書き方を見分ける(お返し帳には金額を残さない)", () => {
  for (const s of ["5000円のお菓子", "1,000円", "３千円くらい", "2万円", "¥500", "￥１２００", "10 円"]) assert.equal(containsAmount(s), true, s);
  for (const s of ["円満に済んだ", "お菓子を3箱", "10月の引っ越し", "2人で手伝ってくれた", "円卓"]) assert.equal(containsAmount(s), false, s);
});

test("足す: 日付は今日、種類は物、もらった物のお返しは「要る」。返した物を書けば「済み」", () => {
  clear();
  const r = add({});
  assert.equal(r.date, TODAY);
  assert.equal(r.kind, "item");
  assert.equal(r.direction, "received");
  assert.equal(r.returnState, "needed");
  assert.equal(r.book, "private");
  assert.equal(add({ returnWhat: "お茶" }).returnState, "done");
  assert.equal(add({ returnState: "none" }).returnState, "none");
  // こちらからした物には、お返しの欄を持たせない
  const g = add({ direction: "given", returnState: "needed", returnWhat: "x" });
  assert.equal(g.returnState, null);
  assert.equal(g.returnWhat, null);
});

test("足す: 誰・何をが無い物、金額、形の違う日付、長すぎる文は断る", () => {
  assert.throws(() => add({ person: " " }), /誰から\(誰へ\)かを書いて/);
  assert.throws(() => add({ what: undefined }), /何をもらったか/);
  assert.throws(() => add({ what: "5000円のお菓子" }), /金額は書けません/);
  assert.throws(() => add({ memo: "お返しは¥3000くらい" }), /金額は書けません/);
  assert.throws(() => add({ occasion: "2万円のお祝い" }), /金額は書けません/);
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
  assert.throws(() => updateRecord(r.id, { memo: "1,500円" }), /金額は書けません/);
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

test("AIが使える冊: 名前に結び付けた鍵のプライベートAIは私用、事業AIは事業。全員の鍵・ほかのAIは使えない", () => {
  assert.equal(bookForAi("ai:claude-code:private", true), "private");
  assert.equal(bookForAi("ai:claude-code:haruki", true), "business");
  assert.equal(bookForAi("ai:claude-code:private", false), null, "全員で使う鍵は名乗りを変えられる");
  assert.equal(bookForAi("ai:claude-code:app-dev", true), null);
  assert.equal(bookForAi("human", false), null);
  assert.deepEqual(Object.values(AI_BOOKS).sort(), ["business", "private"]);
});

test("鍵の見分け: 全員の鍵は名乗りのまま boundAi=false、名前に結び付けた鍵は名乗りを変えられず boundAi=true", () => {
  const req = (token: string, actor = "claude-code:private") =>
    new NextRequest("http://localhost/api/mcp", { method: "POST", headers: { authorization: `Bearer ${token}`, "x-actor-id": actor } });
  process.env.API_TOKEN = "ok-382-shared";
  try {
    assert.deepEqual(apiIdentity(req("ok-382-shared")), { actor: "ai:claude-code:private", boundAi: false });
    const bound = issueToken("プライベートAI(#382)", "claude-code:private", "full");
    assert.deepEqual(apiIdentity(req(bound.token, "claude-code:haruki")), { actor: "ai:claude-code:private", boundAi: true }, "名乗りを変えても鍵の名前になる");
    const unbound = issueToken("名前の無い鍵(#382)", null, "full");
    assert.deepEqual(apiIdentity(req(unbound.token)), { actor: "ai:claude-code:private", boundAi: false });
    assert.equal(apiIdentity(req("wrong")), null);
  } finally {
    delete process.env.API_TOKEN;
  }
});

test("画面の口は人間だけ。足す・直す・消す。金額や札の無い物は断る", async () => {
  clear();
  const req = (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) =>
    new NextRequest(`http://localhost${url}`, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const ctx = (id: number | string) => ({ params: Promise.resolve({ id: String(id) }) });
  const created = await addRoute(req("POST", "/api/okaeshi", { book: "business", person: "鈴木さん", what: "取引先の紹介", kind: "help" }));
  assert.equal(created.status, 200);
  const rec = ((await created.json()) as { record: { id: number; book: string; createdBy: string } }).record;
  assert.equal(rec.book, "business");
  assert.equal(rec.createdBy, "human");
  assert.equal((await addRoute(req("POST", "/api/okaeshi", { person: "a", what: "b" }))).status, 400, "札が要る");
  assert.equal((await addRoute(req("POST", "/api/okaeshi", { book: "private", person: "a", what: "3000円の品" }))).status, 400);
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
