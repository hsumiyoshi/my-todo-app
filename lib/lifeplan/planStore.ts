import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { BASE_PLAN, PCT_MAX, PERIODS_MAX, PLAN_NAME_MAX, PLANS_MAX, type WorkPeriod, type WorkPlan } from "./plans";
import { LifeplanInputError } from "./store";

/** 働き方の案(#496)の読み書き。人間の画面の口(app/api/lifeplan/plans)だけが使う */

const YEAR_MIN = 1900;
const YEAR_MAX = 2200;

function year(v: unknown, name: string): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < YEAR_MIN || n > YEAR_MAX) throw new LifeplanInputError(`${name}は西暦の年で書いてください`);
  return n;
}

/** 1つの区切りを確かめる。終わりの年が空ならずっと */
function cleanPeriod(raw: unknown): WorkPeriod {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const from = year(r.from, "始まりの年");
  const to = r.to === null || r.to === undefined || r.to === "" ? null : year(r.to, "終わりの年");
  if (to !== null && to < from) throw new LifeplanInputError("終わりの年は、始まりの年より後にしてください");
  const pct = Number(r.pct);
  if (!Number.isInteger(pct) || pct < 0 || pct > PCT_MAX) throw new LifeplanInputError(`手取りの割合は0〜${PCT_MAX}%の整数で書いてください`);
  return { from, to, pct };
}

/** 案の並びを確かめる。id は残っている案の番号か null(足す) */
export function cleanPlans(raw: unknown): { id: number | null; name: string; periods: WorkPeriod[] }[] {
  if (!Array.isArray(raw)) throw new LifeplanInputError("案の並びが読めません");
  if (raw.length > PLANS_MAX) throw new LifeplanInputError(`案は${PLANS_MAX}つまでにしてください(今のままと合わせて${PLANS_MAX + 1}本の線で比べます)`);
  const names = new Set<string>([BASE_PLAN.name]);
  return raw.map((v) => {
    const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
    const id = o.id === undefined || o.id === null ? null : Number(o.id);
    if (id !== null && (!Number.isInteger(id) || id <= 0)) throw new LifeplanInputError("案の番号が読めません");
    const name = typeof o.name === "string" ? o.name.replace(/\s+/g, " ").trim() : "";
    if (!name) throw new LifeplanInputError("案の名前を書いてください");
    if (name.length > PLAN_NAME_MAX) throw new LifeplanInputError(`案の名前は${PLAN_NAME_MAX}文字までにしてください`);
    if (names.has(name)) throw new LifeplanInputError(`案の名前「${name}」が重なっています`);
    names.add(name);
    if (!Array.isArray(o.periods) || o.periods.length > PERIODS_MAX) throw new LifeplanInputError(`区切りは1つの案に${PERIODS_MAX}個までです`);
    return { id, name, periods: o.periods.map(cleanPeriod) };
  });
}

type PlanRow = { id: number; name: string; periods: string };
const toPlan = (r: PlanRow): WorkPlan => ({ id: r.id, name: r.name, periods: JSON.parse(r.periods) as WorkPeriod[] });

export function listPlans(): WorkPlan[] {
  return getDb().all<PlanRow>(sql`SELECT id, name, periods FROM life_work_plans ORDER BY sort, id`).map(toPlan);
}

/** 案の並びを丸ごと残す。並びに無い案は消す(選んだ記録は写しで残る) */
export function savePlans(raw: unknown, now: string): WorkPlan[] {
  const items = cleanPlans(raw);
  const db = getDb();
  const known = new Set(db.all<{ id: number }>(sql`SELECT id FROM life_work_plans`).map((r) => r.id));
  const ids = items.flatMap((i) => (i.id === null ? [] : [i.id]));
  if (new Set(ids).size !== ids.length) throw new LifeplanInputError("同じ案が2回あります");
  for (const id of ids) if (!known.has(id)) throw new LifeplanInputError("見つからない案があります。画面を開き直してください");
  db.transaction(() => {
    for (const id of known) if (!ids.includes(id)) db.run(sql`DELETE FROM life_work_plans WHERE id = ${id}`);
    items.forEach((it, i) => {
      const periods = JSON.stringify(it.periods);
      if (it.id === null) db.run(sql`INSERT INTO life_work_plans (name, periods, sort, created_at, updated_at) VALUES (${it.name}, ${periods}, ${i}, ${now}, ${now})`);
      else db.run(sql`UPDATE life_work_plans SET name = ${it.name}, periods = ${periods}, sort = ${i}, updated_at = ${now} WHERE id = ${it.id}`);
    });
  });
  return listPlans();
}

export interface PlanChoice {
  year: number;
  planId: number;
  name: string;
  periods: WorkPeriod[];
  chosenAt: string;
}

export function listChoices(): PlanChoice[] {
  return getDb()
    .all<{ year: number; plan_id: number; name: string; periods: string; chosen_at: string }>(sql`SELECT year, plan_id, name, periods, chosen_at FROM life_plan_choices ORDER BY year DESC`)
    .map((r) => ({ year: r.year, planId: r.plan_id, name: r.name, periods: JSON.parse(r.periods) as WorkPeriod[], chosenAt: r.chosen_at }));
}

/**
 * 1年に1回、選んだ案に印を付ける。planId 0 は今のまま、null は印を外す。今年より先の年には付けない。
 * 案の名前と区切りを写しで残す(後で案を直しても、その年に選んだ物が分かる)
 */
export function setChoice(rawYear: unknown, rawPlanId: unknown, thisYear: number, now: string): PlanChoice | null {
  const y = year(rawYear, "年");
  if (y > thisYear) throw new LifeplanInputError("先の年には印を付けられません");
  if (rawPlanId === null || rawPlanId === undefined) {
    getDb().run(sql`DELETE FROM life_plan_choices WHERE year = ${y}`);
    return null;
  }
  const planId = Number(rawPlanId);
  const plan = planId === BASE_PLAN.id ? BASE_PLAN : listPlans().find((p) => p.id === planId);
  if (!Number.isInteger(planId) || !plan) throw new LifeplanInputError("選んだ案が見つかりません。画面を開き直してください");
  const periods = JSON.stringify(plan.periods);
  getDb().run(sql`INSERT INTO life_plan_choices (year, plan_id, name, periods, chosen_at) VALUES (${y}, ${plan.id}, ${plan.name}, ${periods}, ${now})
    ON CONFLICT(year) DO UPDATE SET plan_id = excluded.plan_id, name = excluded.name, periods = excluded.periods, chosen_at = excluded.chosen_at`);
  return { year: y, planId: plan.id, name: plan.name, periods: plan.periods, chosenAt: now };
}
