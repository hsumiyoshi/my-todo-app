/** #496 ライフプランの働き方の案。手取りの割合の当て方、案の比べ、グラフの目盛り、案と選んだ記録の保存、人間の画面だけが読むこと。金額と名前はすべて作り物 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import type { LifePerson } from "../lib/lifeplan/model";
import { DEFAULT_MONEY, projectMoney, type MoneySettings } from "../lib/lifeplan/money";
import { BASE_PLAN, comparePlans, incomeRateOf, niceTicks, presets, type WorkPlan } from "../lib/lifeplan/plans";
import { cleanPlans, listChoices, listPlans, savePlans, setChoice } from "../lib/lifeplan/planStore";
import { LifeplanInputError } from "../lib/lifeplan/store";
import { exportAll } from "../lib/tasks";
import { GET as lifeplanGet } from "../app/api/lifeplan/route";
import { PUT as plansPut } from "../app/api/lifeplan/plans/route";
import { PUT as choicePut } from "../app/api/lifeplan/plans/choice/route";

const NOW = "2026-11-04T00:00:00.000Z";
const me: LifePerson = { id: 1, name: "本人仮", relation: "本人", birthYm: "1990-06", birthDay: null, sex: null, sort: 0 };
const money: MoneySettings = { ...DEFAULT_MONEY, balances: { cash: 10_000_000, reserves: 0, investments: 0, loans: 0 }, income: 6_000_000, living: 5_000_000, retireAge: 65 };
const plan = (id: number, periods: WorkPlan["periods"], name = `案${id}`): WorkPlan => ({ id, name, periods });
const bad = (fn: () => unknown, what: string) => assert.throws(fn, LifeplanInputError, what);

test("手取りの割合: 区切りの年は両端を含み、終わりが無ければずっと。重なる時は後の区切り。外の年は100%", () => {
  const p = plan(1, [
    { from: 2027, to: 2029, pct: 80 },
    { from: 2029, to: 2029, pct: 0 },
    { from: 2035, to: null, pct: 50 },
  ]);
  assert.deepEqual([2026, 2027, 2028, 2029, 2030, 2034, 2035, 2080].map((y) => incomeRateOf(p, y)), [1, 0.8, 0.8, 0, 1, 1, 0.5, 0.5]);
  assert.equal(incomeRateOf(BASE_PLAN, 2030), 1, "今のままは100%");
});

test("見通しに割合を当てる: 手取りだけを変え、年金と生活費はそのまま。止まる年齢の後は割合に関係なく0", () => {
  const rows = projectMoney([me], money, 2026, (y) => (y >= 2027 ? 0.8 : 1));
  const at = (y: number) => rows.find((r) => r.year === y)!;
  assert.equal(at(2026).income, 6_000_000);
  assert.equal(at(2027).income, 4_800_000);
  assert.equal(at(2027).living, 5_000_000);
  assert.equal(at(2055).income, 0, "65歳の年からは手取りなし");
  assert.equal(projectMoney([me], money, 2026, () => 1 / 3).find((r) => r.year === 2026)!.income, 2_000_000, "円に丸める");
  assert.equal(projectMoney([me], { ...money, income: 1_234_567 }, 2026, () => 0.8).find((r) => r.year === 2026)!.income, 987_654, "端数は四捨五入する(987,653.6円)");
  assert.deepEqual(projectMoney([me], money, 2026), projectMoney([me], money, 2026, () => 1), "割合を渡さなければ今のまま");
});

test("案を比べる: 先頭は今のまま。一番少ない年と、65歳・90歳の年の残高を出す", () => {
  const four = plan(1, [{ from: 2027, to: null, pct: 80 }], "週4日");
  const [base, p] = comparePlans([me], money, [four], 2026);
  assert.equal(base.plan.name, "今のまま");
  assert.equal(p.plan.name, "週4日");
  // 今のまま: 毎年 +100万円、65歳から −500万円/年
  assert.equal(base.at65, 10_000_000 + 100 * 10000 * (2055 - 2026) - 5_000_000);
  assert.equal(base.at90, base.rows.find((r) => r.year === 2080)!.balance);
  // 週4日: 2027年から毎年 −20万円
  assert.equal(p.rows.find((r) => r.year === 2027)!.balance, 10_000_000 + 1_000_000 - 200_000);
  assert.ok(p.at65! < base.at65!, "収入が減れば65歳の残高も減る");
  assert.equal(p.lowest?.year, 2089, "一番少ない年は最後の年");
  const young: LifePerson = { ...me, birthYm: "1950-01" };
  const [old] = comparePlans([young], money, [], 2026);
  assert.equal(old.at65, null, "見通しの外の年齢は出さない");
  assert.equal(old.at90, old.rows.find((r) => r.year === 2040)!.balance);
  assert.deepEqual(comparePlans([], money, [four], 2026).map((r) => [r.rows.length, r.at65]), [[0, null], [0, null]], "本人がいなければ空");
});

test("ひな形: 週4日は80%、年に1か月休むは92%、数か月休むは3年後に50%", () => {
  assert.deepEqual(presets(2026), [
    { name: "週4日にする", periods: [{ from: 2027, to: null, pct: 80 }] },
    { name: "年に1か月休む", periods: [{ from: 2027, to: null, pct: 92 }] },
    { name: "数か月休む", periods: [{ from: 2029, to: 2029, pct: 50 }] },
  ]);
});

test("グラフの目盛り: 0 を含み、きりのよい刻みで、最小と最大を覆う", () => {
  for (const [lo, hi] of [[0, 4870], [-1234, 2600], [100, 180], [-50, -10], [0, 0], [-3.7, 12.2]] as const) {
    const t = niceTicks(lo, hi);
    assert.ok(t.includes(0), `${lo}〜${hi}: 0 を含む ${t}`);
    assert.ok(t[0] <= Math.min(0, lo) && t[t.length - 1] >= Math.max(0, hi), `${lo}〜${hi}: 覆う ${t}`);
    assert.ok(t.length >= 2 && t.length <= 7, `${lo}〜${hi}: 本数 ${t}`);
    const steps = new Set(t.slice(1).map((v, i) => Math.round((v - t[i]) * 1000) / 1000));
    assert.equal(steps.size, 1, `${lo}〜${hi}: 刻みは同じ ${t}`);
    assert.match(String([...steps][0]), /^(1|2|2\.5|5)(0*)$|^0\.(0*)(1|2|25|5)$/, `${lo}〜${hi}: きりのよい刻み ${t}`);
  }
  assert.deepEqual(niceTicks(0, 4870), [0, 1000, 2000, 3000, 4000, 5000]);
  assert.deepEqual(niceTicks(0, 0), [0, 1], "ずっと0でも2本");
  assert.deepEqual(niceTicks(-1234, 2600), [-2000, -1000, 0, 1000, 2000, 3000]);
});

test("案の確かめ: 4つまで。名前は重ねず、今のままは使えない。年と割合は範囲の中", () => {
  const ok = cleanPlans([{ name: " 週4日 ", periods: [{ from: 2027, to: "", pct: "80" }] }]);
  assert.deepEqual(ok, [{ id: null, name: "週4日", periods: [{ from: 2027, to: null, pct: 80 }] }]);
  bad(() => cleanPlans("x"), "並びでない");
  bad(() => cleanPlans(Array.from({ length: 5 }, (_, i) => ({ name: `a${i}`, periods: [] }))), "5つ");
  bad(() => cleanPlans([{ name: "", periods: [] }]), "名前なし");
  bad(() => cleanPlans([{ name: "あ".repeat(21), periods: [] }]), "21文字");
  bad(() => cleanPlans([{ name: "a", periods: [] }, { name: "a", periods: [] }]), "名前が重なる");
  bad(() => cleanPlans([{ name: "今のまま", periods: [] }]), "今のままは使えない");
  bad(() => cleanPlans([{ name: "a", periods: Array.from({ length: 11 }, () => ({ from: 2027, pct: 1 })) }]), "区切り11個");
  bad(() => cleanPlans([{ name: "a" }]), "区切りが無い");
  bad(() => cleanPlans([{ name: "a", periods: [{ from: 1899, pct: 1 }] }]), "1899年");
  bad(() => cleanPlans([{ name: "a", periods: [{ from: 2030, to: 2029, pct: 1 }] }]), "終わりが前");
  bad(() => cleanPlans([{ name: "a", periods: [{ from: 2030, pct: 201 }] }]), "201%");
  bad(() => cleanPlans([{ name: "a", periods: [{ from: 2030, pct: -1 }] }]), "マイナス");
  bad(() => cleanPlans([{ name: "a", periods: [{ from: 2030, pct: 1.5 }] }]), "小数");
  bad(() => cleanPlans([{ id: 0, name: "a", periods: [] }]), "番号0");
  assert.equal(cleanPlans(Array.from({ length: 4 }, (_, i) => ({ name: `a${i}`, periods: [] }))).length, 4);
  assert.deepEqual(cleanPlans([{ name: "a", periods: [{ from: 2030, to: 2030, pct: 0 }, { from: 2031, pct: 200 }] }])[0].periods, [
    { from: 2030, to: 2030, pct: 0 },
    { from: 2031, to: null, pct: 200 },
  ]);
  assert.equal(cleanPlans([{ name: "a".repeat(20), periods: [] }])[0].name.length, 20);
});

test("案の保存と、選んだ記録: 並びを丸ごと残し、選んだ記録は案を消しても写しで残る", () => {
  assert.deepEqual(listPlans(), []);
  const [a, b] = savePlans([{ name: "週4日", periods: [{ from: 2027, pct: 80 }] }, { name: "休む", periods: [{ from: 2029, to: 2029, pct: 0 }] }], NOW);
  assert.deepEqual([a.name, b.name], ["週4日", "休む"]);
  const swapped = savePlans([{ id: b.id, name: "半年休む", periods: [{ from: 2029, to: 2029, pct: 50 }] }, { id: a.id, name: "週4日", periods: a.periods }], NOW);
  assert.deepEqual(swapped.map((p) => [p.id, p.name]), [[b.id, "半年休む"], [a.id, "週4日"]], "番号を保ったまま直して並べ替える");
  bad(() => savePlans([{ id: 9999, name: "x", periods: [] }], NOW), "見つからない案");
  bad(() => savePlans([{ id: a.id, name: "x", periods: [] }, { id: a.id, name: "y", periods: [] }], NOW), "同じ案が2回");
  assert.equal(listPlans().length, 2, "断った時は変えない");

  assert.equal(setChoice(2026, a.id, 2026, NOW)?.name, "週4日");
  assert.equal(setChoice(2025, 0, 2026, NOW)?.name, "今のまま", "0 は今のまま");
  assert.equal(setChoice(2026, b.id, 2026, NOW)?.name, "半年休む", "同じ年は書き換える");
  bad(() => setChoice(2027, a.id, 2026, NOW), "先の年");
  bad(() => setChoice(2026, 9999, 2026, NOW), "無い案");
  bad(() => setChoice("今年", a.id, 2026, NOW), "年が読めない");
  savePlans([{ id: a.id, name: "週4日", periods: a.periods }], NOW);
  assert.deepEqual(listPlans().map((p) => p.id), [a.id], "並びに無い案は消す");
  assert.deepEqual(listChoices().map((c) => [c.year, c.planId, c.name, c.periods]), [
    [2026, b.id, "半年休む", [{ from: 2029, to: 2029, pct: 50 }]],
    [2025, 0, "今のまま", []],
  ], "選んだ記録は、消した案も名前と区切りの写しで残す。新しい年が先");
  assert.equal(setChoice(2026, null, 2026, NOW), null);
  assert.deepEqual(listChoices().map((c) => c.year), [2025], "null で印を外す");
  savePlans([], NOW);
  setChoice(2025, null, 2026, NOW);
});

test("働き方の案の口は人間の画面だけ。AIの鍵では断り、タスクの書き出しにも入れない", async () => {
  const req = (url: string, init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) =>
    new NextRequest(`http://localhost${url}`, {
      method: init.method ?? "GET",
      headers: { "content-type": "application/json", ...(init.headers ?? {}) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  const put = await plansPut(req("/api/lifeplan/plans", { method: "PUT", body: { plans: [{ name: "週4日", periods: [{ from: 2027, pct: 80 }] }] } }));
  assert.equal(put.status, 200);
  const id = ((await put.json()) as { plans: WorkPlan[] }).plans[0].id;
  assert.equal((await plansPut(req("/api/lifeplan/plans", { method: "PUT", body: { plans: [{ name: "" }] } }))).status, 400);
  const year = Number(new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" }).slice(0, 4));
  const ch = await choicePut(req("/api/lifeplan/plans/choice", { method: "PUT", body: { year, planId: id } }));
  assert.equal(ch.status, 200);
  assert.equal(((await ch.json()) as { choices: { planId: number }[] }).choices[0].planId, id);
  assert.equal((await choicePut(req("/api/lifeplan/plans/choice", { method: "PUT", body: { year: year + 1, planId: id } }))).status, 400, "先の年には付けない");
  const got = (await (await lifeplanGet(req("/api/lifeplan"))).json()) as { plans: WorkPlan[]; choices: unknown[] };
  assert.equal(got.plans[0].name, "週4日");
  assert.equal(got.choices.length, 1);
  process.env.API_TOKEN = "lp-496";
  try {
    const ai = { authorization: "Bearer lp-496", "x-actor-id": "claude-code:private" };
    assert.equal((await plansPut(req("/api/lifeplan/plans", { method: "PUT", headers: ai, body: { plans: [] } }))).status, 403, "AIの鍵では案を書けない");
    assert.equal((await choicePut(req("/api/lifeplan/plans/choice", { method: "PUT", headers: ai, body: { year, planId: 0 } }))).status, 403);
  } finally {
    delete process.env.API_TOKEN;
  }
  assert.equal(listPlans().length, 1, "AIの鍵では変わらない");
  assert.ok(!Object.keys(exportAll()).some((k) => /life|plan/i.test(k)), "タスクの書き出しに案の表を入れない");
});
