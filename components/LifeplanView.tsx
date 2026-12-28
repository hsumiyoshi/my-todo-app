"use client";

import YearGoals from "./YearGoals";
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import AttentionBell from "./AttentionBell";
import { showToast } from "./taskActions";
import {
  ageOn,
  anchorOf,
  birthYearOf,
  birthsIn,
  buildRoadmap,
  lifeOutlook,
  milestoneDate,
  placementOf,
  RELATIONS,
  type LifePerson,
  type Milestone,
  type Relation,
  type Sex,
} from "@/lib/lifeplan/model";
import { BIRTHS_SOURCE, LIFE_TABLE_SOURCE } from "@/lib/lifeplan/stats";
import { lowestYear, type MoneyRow, type MoneySettings } from "@/lib/lifeplan/money";
import { manLabel } from "@/lib/lifeplan/moneyForm";
import LifeplanMoney from "./LifeplanMoney";
import LifeplanReview from "./LifeplanReview";
import LifeplanPlans from "./LifeplanPlans";
import { BASE_PLAN, incomeRateOf, type WorkPlan } from "@/lib/lifeplan/plans";
import type { PlanChoice } from "@/lib/lifeplan/planStore";

/**
 * ライフプラン(#493): 本人と家族の生年月から、年ごとの年齢・学年・節目と、その年の世の中を並べる。
 * 年表を見て、まずやるのはタスクを起こすこと(#492 のハルキ)。これから先の節目からは、その日を締切にしたタスクを起こせる。
 * 家族の情報は人間の画面だけが読む(AIの鍵では /api/lifeplan を断る)
 */

interface Draft {
  name: string;
  relation: Relation;
  birthYm: string;
  birthDay: string;
  sex: "" | Sex;
}

const emptyDraft = (relation: Relation): Draft => ({ name: "", relation, birthYm: "", birthDay: "", sex: "" });
const draftOf = (p: LifePerson): Draft => ({ name: p.name, relation: p.relation, birthYm: p.birthYm, birthDay: p.birthDay ? String(p.birthDay) : "", sex: p.sex ?? "" });

async function send(url: string, method: string, body?: unknown): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => null);
  const data = ((await res?.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  return { ok: !!res?.ok, data };
}

/** 出生数を「67.1万人」の形に */
const man = (n: number) => `${(n / 10000).toFixed(1)}万人`;
const pct = (r: number) => `${Math.round(r * 100)}%`;

function PersonForm({ initial, submitLabel, onSubmit, onCancel }: { initial: Draft; submitLabel: string; onSubmit: (d: Draft) => Promise<string | null>; onCancel?: () => void }) {
  const [d, setD] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    const err = await onSubmit(d);
    setBusy(false);
    setError(err);
    if (!err && !onCancel) setD(emptyDraft("子"));
  };
  return (
    <div className="lp-form">
      <label className="lp-field">
        呼び名
        <input value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} aria-label="呼び名" maxLength={40} />
      </label>
      <label className="lp-field">
        続柄
        <select value={d.relation} onChange={(e) => setD({ ...d, relation: e.target.value as Relation })} aria-label="続柄">
          {RELATIONS.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>
      </label>
      <label className="lp-field">
        生年月
        <input type="month" value={d.birthYm} onChange={(e) => setD({ ...d, birthYm: e.target.value })} aria-label="生年月" />
      </label>
      <label className="lp-field lp-narrow">
        日(任意)
        <input inputMode="numeric" value={d.birthDay} onChange={(e) => setD({ ...d, birthDay: e.target.value.replace(/\D/g, "").slice(0, 2) })} aria-label="生まれた日" placeholder="—" />
      </label>
      <label className="lp-field lp-narrow">
        性別(余命に使う)
        <select value={d.sex} onChange={(e) => setD({ ...d, sex: e.target.value as Draft["sex"] })} aria-label="性別">
          <option value="">—</option>
          <option value="m">男</option>
          <option value="f">女</option>
        </select>
      </label>
      <div className="lp-actions">
        <button className="btn primary small" onClick={submit} disabled={busy}>
          {submitLabel}
        </button>
        {onCancel && (
          <button className="btn small" onClick={onCancel}>
            やめる
          </button>
        )}
      </div>
      {error && (
        <p className="lp-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** 節目から起こすタスクの下書き */
interface TaskDraft {
  key: string;
  title: string;
  due: string;
}

export default function LifeplanView() {
  const [people, setPeople] = useState<LifePerson[]>([]);
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [today, setToday] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const [taskDraft, setTaskDraft] = useState<TaskDraft | null>(null);
  const [created, setCreated] = useState<Record<string, { id: string; seq: number }>>({});
  const [money, setMoney] = useState<MoneySettings | null>(null);
  const [moneyRows, setMoneyRows] = useState<MoneyRow[]>([]);
  const [plans, setPlans] = useState<WorkPlan[]>([]);
  const [choices, setChoices] = useState<PlanChoice[]>([]);
  // 年表に重ねる案(#496)。選ばれていなければ、今年に選んだ案(無ければ今のまま)
  const [roadmapPlanId, setRoadmapPlanId] = useState<number | null>(null);

  const load = useCallback(async () => {
    const { ok, data } = await send("/api/lifeplan", "GET");
    if (ok) {
      setPeople(data.people as LifePerson[]);
      setNotes(data.notes as Record<number, string>);
      setMoney((data.money as MoneySettings | null) ?? null);
      setPlans((data.plans as WorkPlan[] | undefined) ?? []);
      setChoices((data.choices as PlanChoice[] | undefined) ?? []);
      setToday(String(data.today));
    }
    setLoaded(true);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const thisYear = today ? Number(today.slice(0, 4)) : new Date().getFullYear();
  const decades = useMemo(() => buildRoadmap(people, thisYear), [people, thisYear]);
  const byId = useMemo(() => new Map(people.map((p) => [p.id, p])), [people]);
  const anchor = anchorOf(people);
  const shownPlanId = roadmapPlanId ?? choices.find((c) => c.year === thisYear)?.planId ?? BASE_PLAN.id;
  const roadmapPlan = [BASE_PLAN, ...plans].find((p) => p.id === shownPlanId) ?? BASE_PLAN;
  const incomeRate = useCallback((y: number) => incomeRateOf(roadmapPlan, y), [roadmapPlan]);
  // お金の見通し(#495)。金額を入れる前は LifeplanMoney が空で渡すので、年表に「お金」を出さない
  const moneyByYear = useMemo(() => new Map(moneyRows.map((r) => [r.year, r])), [moneyRows]);
  const lowYear = lowestYear(moneyRows)?.year;

  const body = (d: Draft) => ({ name: d.name, relation: d.relation, birthYm: d.birthYm, birthDay: d.birthDay || null, sex: d.sex || null });
  const add = async (d: Draft) => {
    const { ok, data } = await send("/api/lifeplan", "POST", body(d));
    if (!ok) return String(data.error ?? "足せませんでした。もう一度押してください");
    await load();
    return null;
  };
  const update = async (id: number, d: Draft) => {
    const { ok, data } = await send(`/api/lifeplan/people/${id}`, "PATCH", body(d));
    if (!ok) return String(data.error ?? "直せませんでした。もう一度押してください");
    setEditing(null);
    await load();
    return null;
  };
  const remove = async (p: LifePerson) => {
    if (!window.confirm(`${p.name}を年表から外しますか`)) return;
    const { ok } = await send(`/api/lifeplan/people/${p.id}`, "DELETE");
    if (!ok) showToast({ text: "外せませんでした。もう一度押してください", tone: "error" });
    await load();
  };
  const saveNote = async (decade: number, note: string) => {
    if ((notes[decade] ?? "") === note.trim()) return;
    const { ok, data } = await send("/api/lifeplan/notes", "PUT", { decade, note });
    if (ok) setNotes(data.notes as Record<number, string>);
    else showToast({ text: String(data.error ?? "メモを残せませんでした"), tone: "error" });
  };

  const openTaskDraft = (p: LifePerson, year: number, m: Milestone) => {
    const key = `${p.id}:${year}:${m.label}`;
    setTaskDraft({ key, title: `${p.name}の${m.label.replace(/\(\d+歳\)$/, "")}(${year}年)`, due: milestoneDate(p, year, m.kind) });
  };
  const createTask = async () => {
    if (!taskDraft) return;
    const title = taskDraft.title.trim();
    if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(taskDraft.due)) return;
    const { ok, data } = await send("/api/tasks", "POST", { title, dueDate: taskDraft.due, ...placementOf(taskDraft.due, today) });
    if (!ok) {
      showToast({ text: String(data.error ?? "タスクを起こせませんでした"), tone: "error" });
      return;
    }
    const task = data.task as { id: string; seq: number };
    setCreated((c) => ({ ...c, [taskDraft.key]: task }));
    setTaskDraft(null);
    showToast({ text: `#${task.seq} を起こしました` });
  };

  return (
    <>
      <div className="page-header">
        <h1 className="view-title">ライフプラン</h1>
        <div className="header-tools">
          <AttentionBell />
        </div>
      </div>

      {/* 今年の目標(#730 の段3)。テーマごとに1行。ホームの「今週の目標」の下に出る */}
      <YearGoals />

      <section className="lp-card" aria-label="家族">
        <h2 className="lp-h2">家族</h2>
        <p className="lp-hint">家族の情報は、あなたの画面だけが読めます。AI の鍵では読めません。</p>
        {people.length > 0 && (
          <ul className="lp-people-list">
            {people.map((p) => {
              const age = today ? ageOn(p, today) : null;
              const outlook = p.sex && age !== null ? lifeOutlook(p.sex, age) : null;
              const births = birthsIn(birthYearOf(p));
              return (
                <li key={p.id} className="lp-person">
                  {editing === p.id ? (
                    <PersonForm initial={draftOf(p)} submitLabel="直す" onSubmit={(d) => update(p.id, d)} onCancel={() => setEditing(null)} />
                  ) : (
                    <>
                      <div className="lp-person-head">
                        <b>{p.name}</b>
                        <span className="lp-tag">{p.relation}</span>
                        <span className="small muted">
                          {p.birthYm.replace("-", "年")}月{p.birthDay ? `${p.birthDay}日` : ""}生まれ{age !== null && age >= 0 ? `・今${age}歳` : ""}
                        </span>
                        <span className="lp-person-tools">
                          <button className="lp-link" onClick={() => setEditing(p.id)}>
                            直す
                          </button>
                          <button className="lp-link" onClick={() => remove(p)} aria-label={`${p.name}を外す`}>
                            外す
                          </button>
                        </span>
                      </div>
                      <div className="small muted lp-person-sub">
                        {births && (
                          <span>
                            生まれた年の出生数 {man(births.count)}
                            {births.provisional ? "(概数)" : ""}
                          </span>
                        )}
                        {outlook && (
                          <span>
                            平均余命 {outlook.remaining}年(およそ{Math.round(outlook.expectedAge)}歳まで)
                            {outlook.survive.length > 0 && `・生きる割合 ${outlook.survive.map((s) => `${s.age}歳 ${pct(s.rate)}`).join("・")}`}
                          </span>
                        )}
                        {!p.sex && <span>性別を入れると、平均余命を出します</span>}
                      </div>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <details className="lp-add" open={loaded && people.length === 0}>
          <summary>{people.length === 0 ? "まず本人を足してください" : "家族を足す"}</summary>
          <PersonForm key={people.length} initial={emptyDraft(people.length === 0 ? "本人" : "子")} submitLabel="足す" onSubmit={add} />
        </details>
      </section>

      {anchor && <LifeplanReview people={people} thisYear={thisYear} />}

      {anchor && (
        <LifeplanMoney
          people={people}
          saved={money}
          thisYear={thisYear}
          onSaved={setMoney}
          onRows={setMoneyRows}
          incomeRate={incomeRate}
          planName={roadmapPlan.id === BASE_PLAN.id ? undefined : roadmapPlan.name}
        />
      )}

      {anchor && (
        <LifeplanPlans
          people={people}
          money={money}
          plans={plans}
          choices={choices}
          thisYear={thisYear}
          roadmapPlanId={roadmapPlan.id}
          onPlans={setPlans}
          onChoices={setChoices}
          onRoadmap={(p) => setRoadmapPlanId(p.id)}
        />
      )}

      {anchor && (
        <section className="lp-roadmap" aria-label="年表">
          <div className="lp-roadmap-head">
            <h2 className="lp-h2">年表({anchor.name}の0〜99歳)</h2>
            <a href={`#y${thisYear}`} className="small">
              今年へ
            </a>
          </div>
          {decades.map((d) => (
            <details key={d.decade} className="lp-decade" open={d.open}>
              <summary>
                <span className="lp-decade-label">{d.label}</span>
                {notes[d.decade] && <span className="small muted lp-decade-note">{notes[d.decade].split("\n")[0].slice(0, 40)}</span>}
              </summary>
              <textarea
                className="lp-note"
                aria-label={`${d.label}のメモ`}
                placeholder="この10年のメモ(見解・やりたいこと)。離れると残ります"
                defaultValue={notes[d.decade] ?? ""}
                key={`${d.decade}:${notes[d.decade] ?? ""}`}
                onBlur={(e) => saveNote(d.decade, e.target.value)}
                rows={2}
              />
              <ol className="lp-years">
                {d.rows.map((row) => {
                  const marks = row.people.flatMap((yp) => {
                    const p = byId.get(yp.id);
                    return p ? yp.milestones.map((m) => ({ p, m })) : [];
                  });
                  return (
                    <li key={row.year} id={`y${row.year}`} className={`lp-year ${row.year === thisYear ? "is-now" : ""}`}>
                      <div className="lp-yhead">
                        <strong>{row.year}</strong>
                        <span className="small muted">{row.era}</span>
                        {row.year === thisYear && <span className="lp-now">今年</span>}
                      </div>
                      <div className="lp-chips">
                        {row.people.map((yp) => {
                          const p = byId.get(yp.id);
                          if (!p || yp.age === null) return null;
                          return (
                            <span key={yp.id} className="lp-chip">
                              {p.name} {yp.age}歳{yp.stage ? `・${yp.stage}` : ""}
                            </span>
                          );
                        })}
                      </div>
                      {marks.length > 0 && (
                        <ul className="lp-marks">
                          {marks.map(({ p, m }) => {
                            const key = `${p.id}:${row.year}:${m.label}`;
                            const due = milestoneDate(p, row.year, m.kind);
                            const done = created[key];
                            return (
                              <li key={key}>
                                <span>
                                  {p.name}: {m.label}
                                </span>
                                {done ? (
                                  <Link href={`/tasks/${done.id}`} className="small">
                                    #{done.seq} を起こした
                                  </Link>
                                ) : (
                                  today &&
                                  due >= today && (
                                    <button className="lp-link small" onClick={() => openTaskDraft(p, row.year, m)}>
                                      タスクにする
                                    </button>
                                  )
                                )}
                                {taskDraft?.key === key && (
                                  <div className="lp-task-draft">
                                    <input value={taskDraft.title} onChange={(e) => setTaskDraft({ ...taskDraft, title: e.target.value })} aria-label="起こすタスクの題名" maxLength={200} />
                                    <label className="small">
                                      締切
                                      <input type="date" value={taskDraft.due} onChange={(e) => setTaskDraft({ ...taskDraft, due: e.target.value })} aria-label="起こすタスクの締切" />
                                    </label>
                                    <span className="small muted">
                                      {placementOf(taskDraft.due, today).status === "backlog"
                                        ? `Backlog に置き、${placementOf(taskDraft.due, today).scheduledDate} に浮上します`
                                        : "Inbox に置きます"}
                                    </span>
                                    <span className="lp-actions">
                                      <button className="btn primary small" onClick={createTask}>
                                        起こす
                                      </button>
                                      <button className="btn small" onClick={() => setTaskDraft(null)}>
                                        やめる
                                      </button>
                                    </span>
                                  </div>
                                )}
                              </li>
                            );
                          })}
                        </ul>
                      )}
                      {moneyByYear.has(row.year) && (
                        <div className={`lp-money small ${row.year === lowYear ? "is-low" : ""} ${moneyByYear.get(row.year)!.balance < 0 ? "is-minus" : ""}`}>
                          お金: 残高 {manLabel(moneyByYear.get(row.year)!.balance)}
                          {moneyByYear.get(row.year)!.education > 0 && `・教育費 ${manLabel(moneyByYear.get(row.year)!.education)}`}
                          {moneyByYear.get(row.year)!.pension > 0 && `・年金 ${manLabel(moneyByYear.get(row.year)!.pension)}`}
                          {row.year === lowYear && "(一番少ない年)"}
                        </div>
                      )}
                      {(row.births || row.events.length > 0 || row.periods.length > 0) && (
                        <div className="lp-world small muted">
                          {[
                            row.births ? `出生数 ${man(row.births.count)}${row.births.provisional ? "(概数)" : ""}` : "",
                            ...row.events,
                            ...row.periods.map((p) => `〔${p}〕`),
                          ]
                            .filter(Boolean)
                            .join("・")}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ol>
            </details>
          ))}
          <p className="small muted lp-source">
            出生数: {BIRTHS_SOURCE}。余命: {LIFE_TABLE_SOURCE}。学年と入学・卒業は、4年制の大学まで進む場合で数えています。年齢は、その年の誕生日を迎えた後の年齢です。
          </p>
        </section>
      )}
    </>
  );
}
