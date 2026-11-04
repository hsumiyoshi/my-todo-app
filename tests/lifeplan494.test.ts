/** #494 ライフプランの棚卸し。問いの並び・年ごとの答え・1週間の時間の使い方と、人間の画面だけが読むこと。問い・答え・名前はすべて作り物 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import type { LifePerson } from "../lib/lifeplan/model";
import { addPerson, deletePerson, LifeplanInputError } from "../lib/lifeplan/store";
import { cleanTimeUse, getReview, listQuestions, reviewPeople, saveQuestions, setAnswer, setTimeUse, timeTotal } from "../lib/lifeplan/review";
import { exportAll } from "../lib/tasks";
import { GET as reviewGet } from "../app/api/lifeplan/review/route";
import { PUT as questionsPut } from "../app/api/lifeplan/review/questions/route";
import { PUT as answersPut } from "../app/api/lifeplan/review/answers/route";
import { PUT as timePut } from "../app/api/lifeplan/review/time/route";

const NOW = "2026-11-04T00:00:00.000Z";
const bad = (fn: () => unknown, what: string) => assert.throws(fn, LifeplanInputError, what);

test("時間の合計: 1週間の168時間との差。小数1桁で丸める", () => {
  assert.deepEqual(timeTotal({}), { total: 0, diff: -168 });
  assert.deepEqual(timeTotal({ work: 45, sleep: 49, house: 10.5 }), { total: 104.5, diff: -63.5 });
  assert.deepEqual(timeTotal({ work: 100, sleep: 68 }), { total: 168, diff: 0 });
  assert.deepEqual(timeTotal({ work: 100, sleep: 70.2 }), { total: 170.2, diff: 2.2 });
});

test("棚卸しに答える人: 本人と配偶者だけ", () => {
  const p = (id: number, relation: LifePerson["relation"]): LifePerson => ({ id, name: `仮${id}`, relation, birthYm: "1990-01", birthDay: null, sex: null, sort: id });
  assert.deepEqual(reviewPeople([p(1, "本人"), p(2, "子"), p(3, "配偶者"), p(4, "親"), p(5, "その他")]).map((x) => x.id), [1, 3]);
});

test("問いの並び: 足す・文を直す・並べ替える・外す。外した問いは消さず、番号で戻せる", () => {
  assert.deepEqual(listQuestions(), []);
  const first = saveQuestions([{ text: "  問い  いち " }, { text: "問いに" }, { text: "問いさん" }], NOW);
  assert.deepEqual(first.map((q) => q.text), ["問い いち", "問いに", "問いさん"], "続いた空白をまとめる");
  const [a, b, c] = first.map((q) => q.id);
  const second = saveQuestions([{ id: c, text: "問いさん(直した)" }, { id: a, text: "問い いち" }, { text: "問いよん" }], NOW);
  assert.deepEqual(second.map((q) => [q.id, q.text]).slice(0, 2), [[c, "問いさん(直した)"], [a, "問い いち"]], "番号を保ったまま直して並べ替える");
  assert.equal(second.length, 3);
  assert.ok(!second.some((q) => q.id === b), "並びに無い問いは外す");
  const back = saveQuestions([...second.map((q) => ({ id: q.id, text: q.text })), { id: b, text: "問いに" }], NOW);
  assert.equal(back.at(-1)?.id, b, "外した問いを番号で戻す");
  bad(() => saveQuestions("問い", NOW), "並びでない");
  bad(() => saveQuestions(Array.from({ length: 31 }, (_, i) => ({ text: `q${i}` })), NOW), "31問");
  bad(() => saveQuestions([{ text: " " }], NOW), "空の問い");
  bad(() => saveQuestions([{ text: "あ".repeat(301) }], NOW), "301文字");
  bad(() => saveQuestions([{ id: a, text: "x" }, { id: a, text: "y" }], NOW), "同じ問いが2回");
  bad(() => saveQuestions([{ id: 99999, text: "x" }], NOW), "見つからない問い");
  bad(() => saveQuestions([{ id: "x", text: "x" }], NOW), "番号が読めない");
  assert.equal(listQuestions().length, 4, "断った時は並びを変えない");
  assert.equal(saveQuestions(Array.from({ length: 30 }, (_, i) => ({ text: `q${i}` })), NOW).length, 30, "30問までは受ける");
  saveQuestions([{ id: a, text: "問い いち" }, { id: b, text: "問いに" }], NOW);
});

test("答えと時間: 年×人で残し、前の年と並べて返す。外した問いの答えも読める", () => {
  const me = addPerson({ name: "本人仮", relation: "本人", birthYm: "1990-06" }, NOW, 2026).id;
  const wife = addPerson({ name: "配偶者仮", relation: "配偶者", birthYm: "1991-02" }, NOW, 2026).id;
  const kid = addPerson({ name: "子仮", relation: "子", birthYm: "2020-05" }, NOW, 2026).id;
  const [qa, qb] = listQuestions().map((q) => q.id);
  setAnswer({ year: 2025, personId: me, questionId: qa, answer: "去年の答え" }, NOW);
  setAnswer({ year: 2026, personId: me, questionId: qa, answer: " 今年の答え " }, NOW);
  assert.equal(getReview(2026).answers[String(me)]?.[String(qa)], "今年の答え", "前後の空白を落とす");
  setAnswer({ year: 2026, personId: wife, questionId: qa, answer: "配偶者の答え" }, NOW);
  setAnswer({ year: 2026, personId: me, questionId: qb, answer: "あとで消す" }, NOW);
  setAnswer({ year: 2026, personId: me, questionId: qb, answer: "  \n " }, NOW);
  setAnswer({ year: 2026, personId: me, questionId: qa, answer: "今年の答え(直した)" }, NOW);
  const r = getReview(2026);
  assert.deepEqual(r.answers[String(me)], { [String(qa)]: "今年の答え(直した)" }, "空白だけにすると消し、書き直すと置き換える");
  assert.deepEqual(r.answers[String(wife)], { [String(qa)]: "配偶者の答え" });
  assert.deepEqual(r.prev[String(me)], { [String(qa)]: "去年の答え" });
  assert.equal(getReview("2026").year, 2026);
  bad(() => setAnswer({ year: 1899, personId: me, questionId: qa, answer: "x" }, NOW), "1899年");
  bad(() => setAnswer({ year: 2026.5, personId: me, questionId: qa, answer: "x" }, NOW), "小数の年");
  bad(() => setAnswer({ year: 2026, personId: 99999, questionId: qa, answer: "x" }, NOW), "いない人");
  bad(() => setAnswer({ year: 2026, personId: kid, questionId: qa, answer: "x" }, NOW), "子は答えない");
  bad(() => setAnswer({ year: 2026, personId: me, questionId: 99999, answer: "x" }, NOW), "無い問い");
  bad(() => setAnswer({ year: 2026, personId: me, questionId: qa, answer: "あ".repeat(4001) }, NOW), "4001文字");
  setAnswer({ year: 2026, personId: me, questionId: qa, answer: "あ".repeat(4000) }, NOW);
  // 問いを外しても、答えのある年は読める
  saveQuestions([{ id: qb, text: "問いに" }], NOW);
  const after = getReview(2026);
  assert.deepEqual(after.questions.map((q) => [q.id, q.retired]), [[qb, false], [qa, true]], "外した問いは後ろに、外した印を付けて返す");
  assert.deepEqual(getReview(2030).questions.map((q) => q.id), [qb], "答えの無い年には外した問いを出さない");
  assert.deepEqual(getReview(2027).questions.map((q) => q.id), [qb, qa], "前の年に答えがあれば出す");
  saveQuestions([{ id: qa, text: "問い いち" }, { id: qb, text: "問いに" }], NOW);

  // 1週間の時間の使い方
  assert.deepEqual(setTimeUse({ year: 2026, personId: me, hours: { work: "45", sleep: 49.04, house: "" } }, NOW), { work: 45, sleep: 49 }, "空の欄は持たず、小数1桁に丸める");
  setTimeUse({ year: 2025, personId: me, hours: { work: 50 } }, NOW);
  const t = getReview(2026);
  assert.deepEqual(t.time[String(me)], { work: 45, sleep: 49 });
  assert.deepEqual(t.prevTime[String(me)], { work: 50 });
  setTimeUse({ year: 2026, personId: me, hours: { work: "" } }, NOW);
  assert.equal(getReview(2026).time[String(me)], undefined, "全部空にすると消す");
  bad(() => cleanTimeUse({ nap: 1 }), "無い分け方");
  bad(() => cleanTimeUse({ work: -1 }), "マイナス");
  bad(() => cleanTimeUse({ work: 168.1 }), "168時間を超える");
  bad(() => cleanTimeUse(null), "中身が無い");
  bad(() => setTimeUse({ year: 2026, personId: kid, hours: { work: 1 } }, NOW), "子は答えない");
  assert.deepEqual(cleanTimeUse({ work: 168, sleep: 0 }), { work: 168, sleep: 0 });

  // 家族を外すと、その人の答えと時間も消す
  setTimeUse({ year: 2026, personId: wife, hours: { work: 30 } }, NOW);
  assert.ok(deletePerson(wife));
  const gone = getReview(2026);
  assert.equal(gone.answers[String(wife)], undefined);
  assert.equal(gone.time[String(wife)], undefined);
  deletePerson(me);
  deletePerson(kid);
});

test("棚卸しの口は人間の画面だけ。AIの鍵では断り、タスクの書き出しにも入れない", async () => {
  const req = (url: string, init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) =>
    new NextRequest(`http://localhost${url}`, {
      method: init.method ?? "GET",
      headers: { "content-type": "application/json", ...(init.headers ?? {}) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  const me = addPerson({ name: "本人仮", relation: "本人", birthYm: "1990-06" }, NOW, 2026).id;
  const qs = await questionsPut(req("/api/lifeplan/review/questions", { method: "PUT", body: { questions: [{ text: "口の問い" }] } }));
  assert.equal(qs.status, 200);
  const qid = ((await qs.json()) as { questions: { id: number }[] }).questions[0].id;
  assert.equal((await questionsPut(req("/api/lifeplan/review/questions", { method: "PUT", body: { questions: [{ text: "" }] } }))).status, 400);
  assert.equal((await answersPut(req("/api/lifeplan/review/answers", { method: "PUT", body: { year: 2026, personId: me, questionId: qid, answer: "口の答え" } }))).status, 200);
  assert.equal((await answersPut(req("/api/lifeplan/review/answers", { method: "PUT", body: { year: 2026, personId: me, questionId: 0, answer: "x" } }))).status, 400);
  assert.equal((await timePut(req("/api/lifeplan/review/time", { method: "PUT", body: { year: 2026, personId: me, hours: { work: 40 } } }))).status, 200);
  assert.equal((await timePut(req("/api/lifeplan/review/time", { method: "PUT", body: { year: 2026, personId: me, hours: { work: 999 } } }))).status, 400);
  const got = await reviewGet(req("/api/lifeplan/review?year=2026"));
  assert.equal(got.status, 200);
  assert.equal(got.headers.get("cache-control"), "no-store");
  const body = (await got.json()) as { answers: Record<string, Record<string, string>>; time: Record<string, { work: number }> };
  assert.equal(body.answers[String(me)][String(qid)], "口の答え");
  assert.equal(body.time[String(me)].work, 40);
  assert.equal((await reviewGet(req("/api/lifeplan/review?year=abc"))).status, 400);
  assert.match(String(((await (await reviewGet(req("/api/lifeplan/review"))).json()) as { year: number }).year), /^\d{4}$/, "年を書かなければ今年");
  process.env.API_TOKEN = "lp-494";
  try {
    const ai = { authorization: "Bearer lp-494", "x-actor-id": "claude-code:private" };
    assert.equal((await reviewGet(req("/api/lifeplan/review?year=2026", { headers: ai }))).status, 403, "AIの鍵では答えを読めない");
    assert.equal((await questionsPut(req("/api/lifeplan/review/questions", { method: "PUT", headers: ai, body: { questions: [] } }))).status, 403);
    assert.equal((await answersPut(req("/api/lifeplan/review/answers", { method: "PUT", headers: ai, body: {} }))).status, 403);
    assert.equal((await timePut(req("/api/lifeplan/review/time", { method: "PUT", headers: ai, body: {} }))).status, 403);
    assert.equal((await reviewGet(req("/api/lifeplan/review", { headers: { authorization: "Bearer wrong" } }))).status, 401);
  } finally {
    delete process.env.API_TOKEN;
  }
  assert.equal(listQuestions().length, 1, "AIの鍵では問いが変わらない");
  assert.ok(!Object.keys(exportAll()).some((k) => /life|review/i.test(k)), "タスクの書き出しに棚卸しの表を入れない");
  deletePerson(me);
});
