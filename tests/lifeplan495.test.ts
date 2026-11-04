/** #495 ライフプランのお金の見通し。教育費・年金・残高の計算、設定の確かめ、家計アプリの下書き、人間の画面だけが読むこと。金額と名前はすべて作り物 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import type { LifePerson } from "../lib/lifeplan/model";
import { DEFAULT_MONEY, educationCost, lowestYear, projectMoney, SCHOOL_COST, stageOfGrade, UNIVERSITY_COST, type MoneySettings } from "../lib/lifeplan/money";
import { formOf, manLabel, manToYen, settingsOf, yenToMan } from "../lib/lifeplan/moneyForm";
import { fetchKakeiDraft, kakeiDraft } from "../lib/lifeplan/kakei";
import { cleanMoney, getMoney, LifeplanInputError, setMoney } from "../lib/lifeplan/store";
import { getDb } from "../lib/db";
import { sql } from "drizzle-orm";
import { exportAll } from "../lib/tasks";
import { GET as lifeplanGet } from "../app/api/lifeplan/route";
import { PUT as moneyPut } from "../app/api/lifeplan/money/route";
import { GET as kakeiGet } from "../app/api/lifeplan/kakei/route";

const me: LifePerson = { id: 1, name: "本人仮", relation: "本人", birthYm: "1990-06", birthDay: null, sex: null, sort: 0 };
const kid: LifePerson = { id: 2, name: "子仮", relation: "子", birthYm: "2020-05", birthDay: null, sex: null, sort: 1 };
const spouse: LifePerson = { id: 3, name: "配偶者仮", relation: "配偶者", birthYm: "1991-02", birthDay: null, sex: null, sort: 2 };
const settings = (patch: Partial<MoneySettings> = {}): MoneySettings => ({ ...DEFAULT_MONEY, ...patch });

test("学校の段: 学年の呼び名から幼稚園〜大学", () => {
  assert.deepEqual(["年少", "年長", "小1", "小6", "中3", "高1", "大4", null, "その他"].map((g) => stageOfGrade(g)), [
    "kinder", "kinder", "elementary", "elementary", "junior", "high", "university", null, null,
  ]);
});

test("教育費: 書いていない段は公立。私立・行かないを選べ、大学は1年目に入学料を足す", () => {
  const none = settings();
  assert.equal(educationCost(kid, 2025, none), SCHOOL_COST.kinder.public, "年中");
  assert.equal(educationCost(kid, 2027, none), SCHOOL_COST.elementary.public, "小1");
  assert.equal(educationCost(kid, 2033, none), SCHOOL_COST.junior.public, "中1");
  assert.equal(educationCost(kid, 2036, none), SCHOOL_COST.high.public, "高1");
  assert.equal(educationCost(kid, 2039, none), UNIVERSITY_COST.public.yearly + UNIVERSITY_COST.public.entry, "大1は入学料も");
  assert.equal(educationCost(kid, 2040, none), UNIVERSITY_COST.public.yearly, "大2は授業料だけ");
  assert.equal(educationCost(kid, 2023, none), 0, "幼稚園の前");
  assert.equal(educationCost(kid, 2043, none), 0, "大学の後");
  const chosen = settings({ schools: { "2": { high: "private", university: "none", elementary: "private" } } });
  assert.equal(educationCost(kid, 2036, chosen), SCHOOL_COST.high.private);
  assert.equal(educationCost(kid, 2027, chosen), SCHOOL_COST.elementary.private);
  assert.equal(educationCost(kid, 2033, chosen), SCHOOL_COST.junior.public, "選んでいない段は公立のまま");
  assert.equal(educationCost(kid, 2039, chosen), 0, "大学に行かない");
  const noKinder = settings({ schools: { "2": { kinder: "none", junior: "none" } } });
  assert.equal(educationCost(kid, 2025, noKinder), 0, "幼稚園に行かない");
  assert.equal(educationCost(kid, 2033, noKinder), 0, "中学校で「行かない」を選んだ年");
  const priv = settings({ schools: { "2": { university: "private" } } });
  assert.equal(educationCost(kid, 2039, priv), UNIVERSITY_COST.private.yearly + UNIVERSITY_COST.private.entry);
  assert.equal(educationCost(kid, 2042, priv), UNIVERSITY_COST.private.yearly);
  assert.equal(educationCost({ ...kid, id: 3 }, 2036, chosen), SCHOOL_COST.high.public, "ほかの子の選び方は使わない");
});

test("残高の見通し: 今年から本人の99歳まで。手取りは止まる年齢の前の年まで、年金は始める年齢から", () => {
  const s = settings({
    balances: { cash: 10_000_000, reserves: 1_000_000, investments: 2_000_000, loans: 3_000_000 },
    income: 6_000_000,
    living: 4_000_000,
    retireAge: 65,
    pensions: { "1": { annual: 1_800_000, startAge: 65 } },
    schools: { "2": { high: "private" } },
  });
  const rows = projectMoney([me, kid], s, 2026);
  assert.equal(rows[0].year, 2026);
  assert.equal(rows.at(-1)!.year, 2089, "1990年生まれの99歳");
  assert.equal(rows.length, 64);
  assert.deepEqual(rows[0], { year: 2026, income: 6_000_000, pension: 0, living: 4_000_000, education: SCHOOL_COST.kinder.public, net: 2_000_000 - SCHOOL_COST.kinder.public, balance: 10_000_000 + 2_000_000 - SCHOOL_COST.kinder.public });
  const at = (y: number) => rows.find((r) => r.year === y)!;
  assert.equal(at(2054).income, 6_000_000, "64歳の年は手取りあり");
  assert.equal(at(2055).income, 0, "65歳の年から手取りなし");
  assert.equal(at(2054).pension, 0);
  assert.equal(at(2055).pension, 1_800_000);
  assert.equal(at(2036).education, SCHOOL_COST.high.private);
  assert.equal(at(2043).education, 0);
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    assert.equal(r.net, r.income + r.pension - r.living - r.education, `${r.year}の収支`);
    assert.equal(r.balance, rows[i - 1].balance + r.net, `${r.year}の残高`);
  }
  assert.deepEqual(projectMoney([], s, 2026), [], "本人がいなければ出さない");
  const future: LifePerson = { ...me, birthYm: "2030-01" };
  assert.equal(projectMoney([future], s, 2026)[0].year, 2030, "生まれる前の年は出さない");
});

test("一番少ない年: 残高が一番低い年。同じ額なら早い年", () => {
  const row = (year: number, balance: number) => ({ year, income: 0, pension: 0, living: 0, education: 0, net: 0, balance });
  assert.equal(lowestYear([row(2026, 5), row(2027, 1), row(2028, 1), row(2029, 3)])?.year, 2027);
  assert.equal(lowestYear([row(2026, -1), row(2027, 0)])?.year, 2026);
  assert.equal(lowestYear([]), null);
});

test("設定の確かめ: 円の整数だけを受け、学校は公立・私立・行かないから。書いていない欄は既定", () => {
  assert.deepEqual(cleanMoney({}), DEFAULT_MONEY);
  const ok = cleanMoney({ balances: { cash: "1,200,000円" }, income: 100, retireAge: 70, pensions: { "1": { annual: 50 } }, schools: { "2": { high: "private" } } });
  assert.equal(ok.balances.cash, 1_200_000);
  assert.equal(ok.income, 100);
  assert.equal(ok.retireAge, 70);
  assert.deepEqual(ok.pensions, { "1": { annual: 50, startAge: 65 } });
  assert.deepEqual(ok.schools, { "2": { high: "private" } });
  const bad = (v: unknown) => assert.throws(() => cleanMoney(v), LifeplanInputError, JSON.stringify(v));
  bad(null);
  bad({ income: -1 });
  bad({ income: 1.5 });
  bad({ living: 100_000_000_001 });
  bad({ balances: { loans: "たくさん" } });
  bad({ retireAge: 39 });
  bad({ retireAge: 91 });
  bad({ pensions: { "1": { annual: 1, startAge: 59 } } });
  bad({ pensions: { "1": { annual: 1, startAge: 76 } } });
  bad({ pensions: { x: { annual: 1 } } });
  bad({ schools: { "2": { high: "abroad" } } });
  bad({ schools: { "2": { college: "public" } } });
  bad({ schools: { "a b": { high: "public" } } });
  assert.equal(cleanMoney({ retireAge: 40 }).retireAge, 40);
  assert.equal(cleanMoney({ retireAge: 90 }).retireAge, 90);
  assert.equal(cleanMoney({ living: 100_000_000_000 }).living, 100_000_000_000);
});

test("設定の保存: 1行に残し、書き直すと置き換える。壊れた値は読まない", () => {
  assert.equal(getMoney(), null, "まだ無い");
  setMoney({ income: 100 }, "2026-11-04T00:00:00.000Z");
  assert.equal(getMoney()?.income, 100);
  setMoney({ living: 200 }, "2026-11-04T00:00:01.000Z");
  assert.equal(getMoney()?.income, 0, "書かなかった欄は既定に戻る");
  assert.equal(getMoney()?.living, 200);
  assert.equal(getDb().all<{ key: string }>(sql`SELECT key FROM life_money`).length, 1);
  getDb().run(sql`UPDATE life_money SET value = '{"income":-5}'`);
  assert.equal(getMoney(), null, "確かめに通らない値は読まない");
  getDb().run(sql`DELETE FROM life_money`);
});

test("万円の欄: 画面は万円、データベースは円", () => {
  assert.equal(manToYen("1,234.5"), 12_345_000);
  assert.equal(manToYen(" 30 万円"), 300_000);
  assert.equal(manToYen(""), 0);
  assert.equal(manToYen("-3"), null);
  assert.equal(manToYen("abc"), null);
  assert.equal(yenToMan(12_345_000), "1234.5");
  assert.equal(yenToMan(12_000_000), "1200");
  assert.equal(yenToMan(0), "");
  assert.equal(manLabel(12_345_678), "1,235万円");
  assert.equal(manLabel(-5_000_000), "−500万円");
  const saved = cleanMoney({ balances: { cash: 12_345_000 }, income: 6_000_000, pensions: { "1": { annual: 1_800_000, startAge: 66 } }, schools: { "2": { high: "private" } } });
  const form = formOf(saved, [me, kid, spouse]);
  assert.equal(form.cash, "1234.5");
  assert.deepEqual(form.pensions, { "1": { annual: "180", startAge: "66" }, "3": { annual: "", startAge: "65" } }, "年金の欄は本人と配偶者だけ");
  assert.deepEqual(form.schools, { "2": { high: "private" } }, "学校の欄は子だけ");
  assert.deepEqual(settingsOf(form), { settings: saved, errors: [] }, "欄から戻すと同じ設定");
  const typo = settingsOf({ ...form, living: "四百", retireAge: "", pensions: { "1": { annual: "0", startAge: "99" } }, schools: { "2": { high: "public", junior: "none" } } });
  assert.deepEqual(typo.errors, ["年間の生活費", "手取りが止まる年齢"]);
  assert.equal(typo.settings.living, 0);
  assert.equal(typo.settings.retireAge, 65);
  assert.deepEqual(typo.settings.pensions, {}, "年額0の年金は持たない(年齢も確かめない)");
  assert.deepEqual(typo.settings.schools, { "2": { junior: "none" } }, "公立は既定なので持たない");
  assert.deepEqual(settingsOf({ ...form, pensions: { "1": { annual: "100", startAge: "59" } } }).errors, ["年金を受け取り始める年齢"]);
});

const kakeiBody = { asOf: "2026-11-04", balances: { cash: 1_000_000, reserves: 200_000, investments: 300_000, loans: 400_000 }, last12: { from: "2025-11", to: "2026-10", income: 5_000_000, expense: 3_000_000, repay: 600_000 } };

test("家計アプリの下書き: 残高と12か月の合計だけを読む。返済は生活費に入れない", () => {
  assert.deepEqual(kakeiDraft(kakeiBody), {
    asOf: "2026-11-04",
    from: "2025-11",
    to: "2026-10",
    balances: { cash: 1_000_000, reserves: 200_000, investments: 300_000, loans: 400_000 },
    income: 5_000_000,
    living: 3_000_000,
  });
  assert.equal(kakeiDraft({ ...kakeiBody, balances: { ...kakeiBody.balances, cash: -5 } })?.balances.cash, 0, "マイナスの残高は0に寄せる");
  assert.equal(kakeiDraft(null), null);
  assert.equal(kakeiDraft({ ...kakeiBody, asOf: "today" }), null);
  assert.equal(kakeiDraft({ ...kakeiBody, balances: { ...kakeiBody.balances, loans: "x" } }), null);
  assert.equal(kakeiDraft({ ...kakeiBody, last12: { ...kakeiBody.last12, from: "2025/11" } }), null);
  assert.equal(kakeiDraft({ ...kakeiBody, last12: undefined }), null);
});

test("家計アプリに聞く: 専用の鍵を付け、8秒で諦め、断られた時は理由を返す", async () => {
  assert.equal((await fetchKakeiDraft({})).ok, false);
  assert.deepEqual(await fetchKakeiDraft({ KAKEI_URL: "https://kakei.example" }), { ok: false, status: 503, error: "家計アプリへのつなぎ先が、まだ設定されていません" });
  assert.equal(((await fetchKakeiDraft({ KAKEI_URL: "kakei.example", KAKEI_LIFEPLAN_TOKEN: "t" })) as { status: number }).status, 503);
  const calls: { url: string; auth: string | null; signal: boolean }[] = [];
  const fake = (status: number, body: unknown) =>
    (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), auth: new Headers(init?.headers).get("authorization"), signal: !!init?.signal });
      return new Response(JSON.stringify(body), { status });
    }) as typeof fetch;
  const env = { KAKEI_URL: "https://kakei.example/", KAKEI_LIFEPLAN_TOKEN: "lp-test" };
  const ok = await fetchKakeiDraft(env, fake(200, kakeiBody));
  assert.ok(ok.ok && ok.draft.income === 5_000_000);
  assert.deepEqual(calls[0], { url: "https://kakei.example/api/lifeplan", auth: "Bearer lp-test", signal: true });
  const fail = async (status: number, body: unknown = {}) => {
    const r = await fetchKakeiDraft(env, fake(status, body));
    assert.ok(!r.ok);
    return r;
  };
  assert.match((await fail(401)).error, /鍵/);
  assert.match((await fail(429)).error, /待つ/);
  assert.match((await fail(500)).error, /500/);
  assert.match((await fail(200, { hello: 1 })).error, /形/);
  assert.equal((await fail(500)).status, 502);
  const down = await fetchKakeiDraft(env, (async () => {
    throw new Error("down");
  }) as typeof fetch);
  assert.ok(!down.ok && down.status === 502 && /届きません/.test(down.error));
});

test("お金の口は人間の画面だけ。AIの鍵では断り、タスクの書き出しにも入れない", async () => {
  const req = (url: string, init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) =>
    new NextRequest(`http://localhost${url}`, {
      method: init.method ?? "GET",
      headers: { "content-type": "application/json", ...(init.headers ?? {}) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  const first = (await (await lifeplanGet(req("/api/lifeplan"))).json()) as { money: unknown };
  assert.equal(first.money, null);
  const put = await moneyPut(req("/api/lifeplan/money", { method: "PUT", body: { income: 6_000_000 } }));
  assert.equal(put.status, 200);
  assert.equal(((await put.json()) as { money: MoneySettings }).money.income, 6_000_000);
  assert.equal((await moneyPut(req("/api/lifeplan/money", { method: "PUT", body: { income: -1 } }))).status, 400);
  const got = (await (await lifeplanGet(req("/api/lifeplan"))).json()) as { money: MoneySettings };
  assert.equal(got.money.income, 6_000_000);
  const prev = { url: process.env.KAKEI_URL, token: process.env.KAKEI_LIFEPLAN_TOKEN };
  delete process.env.KAKEI_URL;
  delete process.env.KAKEI_LIFEPLAN_TOKEN;
  const unset = await kakeiGet(req("/api/lifeplan/kakei"));
  assert.equal(unset.status, 503, "つなぎ先が無ければ 503");
  assert.equal(unset.headers.get("cache-control"), "no-store");
  process.env.API_TOKEN = "lp-495";
  try {
    const ai = { authorization: "Bearer lp-495", "x-actor-id": "claude-code:private" };
    assert.equal((await moneyPut(req("/api/lifeplan/money", { method: "PUT", headers: ai, body: { income: 1 } }))).status, 403, "AIの鍵では書けない");
    assert.equal((await kakeiGet(req("/api/lifeplan/kakei", { headers: ai }))).status, 403, "AIの鍵では家計アプリに聞けない");
    assert.equal((await lifeplanGet(req("/api/lifeplan", { headers: ai }))).status, 403);
    assert.equal((await moneyPut(req("/api/lifeplan/money", { method: "PUT", headers: { authorization: "Bearer wrong" }, body: {} }))).status, 401);
  } finally {
    delete process.env.API_TOKEN;
    if (prev.url !== undefined) process.env.KAKEI_URL = prev.url;
    if (prev.token !== undefined) process.env.KAKEI_LIFEPLAN_TOKEN = prev.token;
  }
  assert.equal(getMoney()?.income, 6_000_000, "AIの鍵では書き換わらない");
  assert.ok(!Object.keys(exportAll()).some((k) => /life|money/i.test(k)), "タスクの書き出しにお金の表を入れない");
});
