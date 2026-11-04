/** #493 ライフプランの年表。年齢・学年・節目・余命の計算と、家族の情報を人間の画面だけが読むこと。名前と生年月は作り物 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import {
  adultYear,
  ageOn,
  anchorOf,
  birthsIn,
  buildRoadmap,
  eraLabel,
  lifeOutlook,
  milestoneDate,
  milestonesIn,
  placementOf,
  schoolEntryYear,
  stageIn,
  type LifePerson,
} from "../lib/lifeplan/model";
import { LIFE_TABLE_F, LIFE_TABLE_M } from "../lib/lifeplan/stats";
import { addPerson, deletePerson, LifeplanInputError, listNotes, listPeople, setNote, updatePerson } from "../lib/lifeplan/store";
import { exportAll } from "../lib/tasks";
import { GET as lifeplanGet, POST as lifeplanPost } from "../app/api/lifeplan/route";
import { DELETE as personDelete, PATCH as personPatch } from "../app/api/lifeplan/people/[id]/route";
import { PUT as notesPut } from "../app/api/lifeplan/notes/route";

const person = (birthYm: string, extra: Partial<LifePerson> = {}): LifePerson => ({ id: 1, name: "仮", relation: "本人", birthYm, birthDay: null, sex: null, sort: 0, ...extra });

test("和暦: その年の12月31日の元号。元年は「元」", () => {
  assert.equal(eraLabel(1868), "明治元年");
  assert.equal(eraLabel(1867), "");
  assert.equal(eraLabel(1926), "昭和元年");
  assert.equal(eraLabel(1988), "昭和63年");
  assert.equal(eraLabel(1989), "平成元年");
  assert.equal(eraLabel(2018), "平成30年");
  assert.equal(eraLabel(2019), "令和元年");
  assert.equal(eraLabel(2026), "令和8年");
});

test("小学校に入る年: 4月2日〜翌年4月1日生まれが同じ学年。早生まれは6歳になる年に入る", () => {
  assert.equal(schoolEntryYear(person("2020-05")), 2027);
  assert.equal(schoolEntryYear(person("2021-03")), 2027, "3月生まれは早生まれ");
  assert.equal(schoolEntryYear(person("2021-01")), 2027);
  assert.equal(schoolEntryYear(person("2020-04", { birthDay: 1 })), 2026, "4月1日生まれは前の学年");
  assert.equal(schoolEntryYear(person("2020-04", { birthDay: 2 })), 2027);
  assert.equal(schoolEntryYear(person("2020-04")), 2027, "4月生まれで日が分からない時は2日以降とみなす");
  assert.equal(schoolEntryYear(person("2020-12")), 2027);
});

test("学年: 年少〜年長、小1〜大4。ほかの年は無い", () => {
  const p = person("2020-05");
  const at = (y: number) => stageIn(p, y);
  assert.deepEqual([2023, 2024, 2025, 2026, 2027, 2032, 2033, 2035, 2036, 2038, 2039, 2042, 2043].map(at), [
    null, "年少", "年中", "年長", "小1", "小6", "中1", "中3", "高1", "高3", "大1", "大4", null,
  ]);
});

test("成人: 2001年以前の生まれは20歳、2002〜2004年生まれは2022年、2005年以降は18歳", () => {
  assert.deepEqual([1990, 2001, 2002, 2003, 2004, 2005, 2020].map((y) => adultYear(person(`${y}-06`))), [2010, 2021, 2022, 2022, 2022, 2023, 2038]);
});

test("節目: 誕生・入学・卒業・成人と、還暦・年金・古希・喜寿・米寿", () => {
  const me = person("1990-06");
  const labels = (p: LifePerson, y: number) => milestonesIn(p, y).map((m) => m.label);
  assert.deepEqual(labels(me, 1990), ["誕生"]);
  assert.deepEqual(labels(me, 2010), ["成人"]);
  assert.deepEqual(labels(me, 2050), ["還暦(60歳)"]);
  assert.deepEqual(labels(me, 2055), ["年金の始まり(65歳)"]);
  assert.deepEqual(labels(me, 2060), ["古希(70歳)"]);
  assert.deepEqual(labels(me, 2067), ["喜寿(77歳)"]);
  assert.deepEqual(labels(me, 2078), ["米寿(88歳)"]);
  assert.deepEqual(labels(me, 2026), []);
  const kid = person("2020-05");
  assert.deepEqual([2027, 2033, 2036, 2039, 2043].map((y) => labels(kid, y)), [["小学校入学"], ["中学校入学"], ["高校入学"], ["大学入学"], ["大学卒業"]]);
  assert.deepEqual(labels(kid, 2038), ["成人"]);
  assert.equal(milestonesIn(kid, 2027)[0].kind, "school");
  assert.equal(milestonesIn(me, 2050)[0].kind, "age");
});

test("節目の日: 学校は4月1日、年齢は誕生月の1日(日が分かればその日。月に無い日は月末)", () => {
  assert.equal(milestoneDate(person("2020-05"), 2027, "school"), "2027-04-01");
  assert.equal(milestoneDate(person("1990-06"), 2050, "age"), "2050-06-01");
  assert.equal(milestoneDate(person("1990-06", { birthDay: 15 }), 2050, "age"), "2050-06-15");
  assert.equal(milestoneDate(person("2000-02", { birthDay: 30 }), 2050, "age"), "2050-02-28");
  assert.equal(milestoneDate(person("2000-02", { birthDay: 29 }), 2048, "age"), "2048-02-29");
});

test("満年齢: 日が分からない時は誕生月に入ったら1つ上がる。日が分かればその日から", () => {
  assert.equal(ageOn(person("1990-06"), "2026-05-31"), 35);
  assert.equal(ageOn(person("1990-06"), "2026-06-01"), 36);
  assert.equal(ageOn(person("1990-06", { birthDay: 15 }), "2026-06-14"), 35);
  assert.equal(ageOn(person("1990-06", { birthDay: 15 }), "2026-06-15"), 36);
  assert.equal(ageOn(person("1990-06"), "2026-12-31"), 36);
});

test("余命: 令和7年簡易生命表の平均余命と、80・90・100歳まで生きる割合", () => {
  // 公表値: 0歳の平均余命(平均寿命)は男 81.35年、女 87.33年
  assert.equal(lifeOutlook("m", 0)?.remaining, 81.35);
  assert.equal(lifeOutlook("f", 0)?.remaining, 87.33);
  const m40 = LIFE_TABLE_M.find((r) => r[0] === 40)!;
  const m80 = LIFE_TABLE_M.find((r) => r[0] === 80)!;
  const o = lifeOutlook("m", 40)!;
  assert.equal(o.remaining, m40[2]);
  assert.equal(o.expectedAge, Math.round((40 + m40[2]) * 10) / 10);
  assert.deepEqual(o.survive.map((s) => s.age), [80, 90, 100]);
  assert.equal(o.survive[0].rate, m80[1] / m40[1]);
  // 女の表は女の生存数で割る(男の表と取り違えない)
  const f40 = LIFE_TABLE_F.find((r) => r[0] === 40)!;
  assert.equal(lifeOutlook("f", 40)!.survive[0].rate, LIFE_TABLE_F.find((r) => r[0] === 80)![1] / f40[1]);
  assert.deepEqual(lifeOutlook("f", 85)!.survive.map((s) => s.age), [90, 100], "今の年齢より上だけ");
  assert.deepEqual(lifeOutlook("m", 90)!.survive.map((s) => s.age), [100], "ちょうど90歳なら、90歳は出さない");
  assert.deepEqual(lifeOutlook("m", 105)!.survive, []);
  assert.equal(lifeOutlook("m", 106), null, "表に無い年齢は出さない");
  assert.equal(lifeOutlook("m", -1), null);
});

test("出生数: 確定数と概数を見分け、統計の無い年は出さない", () => {
  assert.deepEqual(birthsIn(1949), { count: 2696638, provisional: false });
  assert.deepEqual(birthsIn(2024), { count: 686173, provisional: false });
  assert.equal(birthsIn(2025)?.provisional, true);
  assert.equal(birthsIn(1945), null);
  assert.equal(birthsIn(2030), null);
});

test("年表: 軸の人の0〜99歳を10年ごとに区切り、今年から先の区切りを開く", () => {
  const me = person("1990-06", { id: 1 });
  const kid = person("2020-05", { id: 2, name: "子", relation: "子" });
  const ds = buildRoadmap([kid, me], 2026);
  assert.equal(ds.length, 10);
  assert.equal(ds[0].label, "0〜9歳(1990〜1999)");
  assert.equal(ds[3].label, "30代(2020〜2029)");
  assert.deepEqual(ds.map((d) => d.open), [false, false, false, true, true, true, true, true, true, true]);
  assert.equal(ds[9].to, 2089);
  const row = (y: number) => ds.flatMap((d) => d.rows).find((r) => r.year === y)!;
  assert.equal(row(2019).people.find((p) => p.id === 2)!.age, null, "生まれる前は年齢を出さない");
  const k2027 = row(2027).people.find((p) => p.id === 2)!;
  assert.equal(k2027.age, 7);
  assert.equal(k2027.stage, "小1");
  assert.deepEqual(k2027.milestones.map((m) => m.label), ["小学校入学"]);
  assert.equal(row(2026).people.find((p) => p.id === 1)!.age, 36);
  assert.equal(row(2019).era, "令和元年");
  assert.ok(row(2025).events.includes("大阪・関西万博"));
  assert.equal(row(2025).births?.provisional, true);
  assert.deepEqual(row(1990).periods, ["バブル景気"]);
  assert.deepEqual(row(2026).periods, []);
  assert.deepEqual(buildRoadmap([], 2026), []);
  // 106歳を超えた年は、年齢も節目も出さない
  const old = person("1930-01", { id: 3, name: "祖父", relation: "親" });
  const rows2 = buildRoadmap([me, old], 2026).flatMap((d) => d.rows);
  assert.equal(rows2.find((r) => r.year === 2035)!.people.find((p) => p.id === 3)!.age, 105);
  assert.equal(rows2.find((r) => r.year === 2036)!.people.find((p) => p.id === 3)!.age, null);
  // 本人がいなければ、並びの最初の人を軸にする
  assert.equal(anchorOf([kid])?.id, 2);
  assert.equal(anchorOf([kid, me])?.id, 1);
  assert.equal(buildRoadmap([kid], 2026)[0].from, 2020);
});

test("節目から起こすタスクの置き場: 締切の1年前が先なら Backlog で浮上させ、近ければ Inbox", () => {
  assert.deepEqual(placementOf("2031-04-01", "2026-11-04"), { status: "backlog", scheduledDate: "2030-04-01" });
  assert.deepEqual(placementOf("2027-04-01", "2026-11-04"), { status: "inbox" });
  assert.deepEqual(placementOf("2027-11-04", "2026-11-04"), { status: "inbox" }, "ちょうど1年後は Inbox");
  assert.deepEqual(placementOf("2028-02-29", "2026-11-04"), { status: "backlog", scheduledDate: "2027-02-28" });
});

test("家族の保存: 足す・直す・外す。足す時は呼び名・続柄・生年月が要る", () => {
  const now = "2026-11-04T00:00:00.000Z";
  const bad = (raw: unknown, re: RegExp) => assert.throws(() => addPerson(raw, now, 2026), (e: unknown) => e instanceof LifeplanInputError && re.test(e.message));
  bad({ relation: "本人", birthYm: "1990-06" }, /呼び名/);
  bad({ name: "仮", relation: "兄", birthYm: "1990-06" }, /続柄/);
  bad({ name: "仮", relation: "本人", birthYm: "2027-01" }, /生年月/);
  bad({ name: "仮", relation: "本人", birthYm: "1990-13" }, /生年月/);
  bad({ name: "仮", relation: "本人", birthYm: "1990-06", birthDay: 32 }, /生まれた日/);
  bad({ name: "仮", relation: "本人", birthYm: "1990-06", sex: "x" }, /性別/);
  // 子を先に足しても、並びは生年月の早い順
  const b = addPerson({ name: "仮の子", relation: "子", birthYm: "2020-05", birthDay: "" }, now, 2026);
  assert.equal(b.birthDay, null);
  const a = addPerson({ name: " 仮の 本人 ", relation: "本人", birthYm: "1990-06", birthDay: "15", sex: "m" }, now, 2026);
  assert.deepEqual([a.name, a.birthDay, a.sex], ["仮の 本人", 15, "m"]);
  assert.deepEqual(listPeople().map((p) => p.name), ["仮の 本人", "仮の子"], "生年月の早い順");
  assert.equal(updatePerson(b.id, { birthDay: 3, sex: "f" }, now, 2026)?.birthDay, 3);
  assert.equal(updatePerson(b.id, { sex: null }, now, 2026)?.sex, null);
  assert.equal(updatePerson(9999, { name: "x" }, now, 2026), null);
  assert.ok(deletePerson(b.id));
  assert.ok(!deletePerson(b.id));
  assert.deepEqual(listPeople().map((p) => p.id), [a.id]);
  deletePerson(a.id);
});

test("10年ごとのメモ: 書く・上書き・空で消す。区切りは 0・10・20…", () => {
  const now = "2026-11-04T00:00:00.000Z";
  setNote(30, "家を探す", now);
  setNote(30, "家を買う", now);
  setNote(40, "  ", now);
  assert.deepEqual(listNotes(), { 30: "家を買う" });
  setNote(30, "", now);
  assert.deepEqual(listNotes(), {});
  assert.throws(() => setNote(35, "x", now), LifeplanInputError);
  assert.throws(() => setNote(100, "x", now), LifeplanInputError);
  assert.throws(() => setNote(30, 1, now), LifeplanInputError);
});

test("家族の情報は人間の画面だけが読む。AIの鍵では口を断り、タスクの書き出しにも入れない", async () => {
  const req = (url: string, init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) =>
    new NextRequest(`http://localhost${url}`, {
      method: init.method ?? "GET",
      headers: { "content-type": "application/json", ...(init.headers ?? {}) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  const added = await lifeplanPost(req("/api/lifeplan", { method: "POST", body: { name: "仮", relation: "本人", birthYm: "1990-06" } }));
  assert.equal(added.status, 200);
  const id = ((await added.json()) as { person: { id: number } }).person.id;
  const got = (await (await lifeplanGet(req("/api/lifeplan"))).json()) as { people: { id: number }[]; notes: object; today: string };
  assert.deepEqual(got.people.map((p) => p.id), [id]);
  assert.match(got.today, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal((await lifeplanPost(req("/api/lifeplan", { method: "POST", body: { name: "" } }))).status, 400);
  process.env.API_TOKEN = "lp-493";
  try {
    const ai = { authorization: "Bearer lp-493", "x-actor-id": "claude-code:private" };
    const params = { params: Promise.resolve({ id: String(id) }) };
    assert.equal((await lifeplanGet(req("/api/lifeplan", { headers: ai }))).status, 403, "AIの鍵では読めない");
    assert.equal((await lifeplanPost(req("/api/lifeplan", { method: "POST", headers: ai, body: { name: "x", relation: "子", birthYm: "2020-01" } }))).status, 403);
    assert.equal((await personPatch(req(`/api/lifeplan/people/${id}`, { method: "PATCH", headers: ai, body: { name: "x" } }), params)).status, 403);
    assert.equal((await personDelete(req(`/api/lifeplan/people/${id}`, { method: "DELETE", headers: ai }), params)).status, 403);
    assert.equal((await notesPut(req("/api/lifeplan/notes", { method: "PUT", headers: ai, body: { decade: 30, note: "x" } }))).status, 403);
    assert.equal((await lifeplanGet(req("/api/lifeplan", { headers: { authorization: "Bearer wrong" } }))).status, 401);
  } finally {
    delete process.env.API_TOKEN;
  }
  assert.equal(listPeople()[0].name, "仮", "AIの鍵では書き換わらない");
  assert.ok(!Object.keys(exportAll()).some((k) => /life/i.test(k)), "タスクの書き出しに家族の表を入れない");
  const params = { params: Promise.resolve({ id: String(id) }) };
  assert.equal((await personPatch(req(`/api/lifeplan/people/${id}`, { method: "PATCH", body: { relation: "兄" } }), params)).status, 400);
  assert.equal((await personPatch(req(`/api/lifeplan/people/${id}`, { method: "PATCH", body: { name: "仮2" } }), params)).status, 200);
  assert.equal((await notesPut(req("/api/lifeplan/notes", { method: "PUT", body: { decade: 30, note: "メモ" } }))).status, 200);
  assert.equal((await personDelete(req(`/api/lifeplan/people/${id}`, { method: "DELETE" }), params)).status, 200);
  assert.equal((await personDelete(req(`/api/lifeplan/people/${id}`, { method: "DELETE" }), params)).status, 404);
});
