"use client";

import { useEffect, useMemo, useState } from "react";
import { showToast } from "./taskActions";
import { anchorOf, birthYearOf, type LifePerson } from "@/lib/lifeplan/model";
import { EDUCATION_SOURCE, lowestYear, projectMoney, SCHOOL_KINDS, STAGE_LABEL, STAGES, type MoneyRow, type MoneySettings, type SchoolKind, type Stage } from "@/lib/lifeplan/money";
import { formOf, manLabel, pensionPeople, schoolPeople, settingsOf, yenToMan, type MoneyForm } from "@/lib/lifeplan/moneyForm";
import type { KakeiDraft } from "@/lib/lifeplan/kakei";

/**
 * ライフプランの「お金の見通し」(#495)。今の残高と年ごとの手取り・年金・生活費・教育費から、残高の見通しを出す。
 * 入力中の値で見通しを出し直し、年表にも渡す(onRows)。「残す」を押すまでデータベースに書かない。
 * 「家計アプリから下書きを読む」は欄を埋めるだけで、残すのは人が確かめてから
 */

const KIND_LABEL: Record<SchoolKind, string> = { public: "公立", private: "私立", none: "行かない" };

export default function LifeplanMoney({
  people,
  saved,
  thisYear,
  onSaved,
  onRows,
  incomeRate,
  planName,
}: {
  people: LifePerson[];
  saved: MoneySettings | null;
  thisYear: number;
  onSaved: (m: MoneySettings) => void;
  onRows: (rows: MoneyRow[]) => void;
  /** 年表に重ねる働き方の案(#496)の、その年の手取りの割合 */
  incomeRate?: (year: number) => number;
  /** 年表に重ねる案の名前(今のままなら出さない) */
  planName?: string;
}) {
  const [form, setForm] = useState<MoneyForm>(() => formOf(saved, people));
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<KakeiDraft | null>(null);
  const [kakeiError, setKakeiError] = useState<string | null>(null);

  // 家族が増えた・減った時は、残した設定から欄を作り直す(書きかけの時は残す)
  const peopleKey = people.map((p) => `${p.id}:${p.relation}`).join(",");
  useEffect(() => {
    if (!dirty) setForm(formOf(saved, people));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved, peopleKey]);

  const { settings, errors } = useMemo(() => settingsOf(form), [form]);
  const rows = useMemo(() => projectMoney(people, settings, thisYear, incomeRate), [people, settings, thisYear, incomeRate]);
  // 金額を入れる前(残した設定も書きかけも無い)は、年表に「お金」を出さない。教育費の既定額だけで残高がマイナスに見えるため
  const active = !!saved || dirty;
  useEffect(() => onRows(active ? rows : []), [rows, onRows, active]);
  const low = lowestYear(rows);
  const firstMinus = rows.find((r) => r.balance < 0) ?? null;
  const anchor = anchorOf(people);

  const set = (patch: Partial<MoneyForm>) => {
    setForm((f) => ({ ...f, ...patch }));
    setDirty(true);
  };
  const yenField = (key: "cash" | "reserves" | "investments" | "loans" | "income" | "living", label: string) => (
    <label className="lp-field">
      {label}
      <span className="lp-yen">
        <input inputMode="decimal" value={form[key]} onChange={(e) => set({ [key]: e.target.value })} aria-label={label} placeholder="0" />
        万円
      </span>
    </label>
  );

  const readKakei = async () => {
    setBusy(true);
    setKakeiError(null);
    const res = await fetch("/api/lifeplan/kakei", { cache: "no-store" }).catch(() => null);
    const data = ((await res?.json().catch(() => null)) ?? {}) as { draft?: KakeiDraft; error?: string };
    setBusy(false);
    if (!res?.ok || !data.draft) {
      setKakeiError(data.error ?? "家計アプリから読めませんでした");
      return;
    }
    const d = data.draft;
    setDraft(d);
    set({
      cash: yenToMan(d.balances.cash),
      reserves: yenToMan(d.balances.reserves),
      investments: yenToMan(d.balances.investments),
      loans: yenToMan(d.balances.loans),
      income: yenToMan(d.income),
      living: yenToMan(d.living),
    });
  };

  const save = async () => {
    if (errors.length) {
      showToast({ text: `読めない欄があります: ${errors.join("・")}`, tone: "error" });
      return;
    }
    setBusy(true);
    const res = await fetch("/api/lifeplan/money", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(settings) }).catch(() => null);
    const data = ((await res?.json().catch(() => null)) ?? {}) as { money?: MoneySettings; error?: string };
    setBusy(false);
    if (!res?.ok || !data.money) {
      showToast({ text: data.error ?? "残せませんでした。もう一度押してください", tone: "error" });
      return;
    }
    setDirty(false);
    setDraft(null);
    onSaved(data.money);
    showToast({ text: "お金の見通しを残しました" });
  };
  const reset = () => {
    setForm(formOf(saved, people));
    setDirty(false);
    setDraft(null);
  };

  const adults = pensionPeople(people);
  const kids = schoolPeople(people);

  return (
    <section className="lp-card" aria-label="お金の見通し">
      <h2 className="lp-h2">お金の見通し</h2>
      <p className="lp-hint">金額は、あなたの画面だけが読めます。AI の鍵では読めません。物価の上がりと運用の増えは入れていない、今のお金の価値で数えます。</p>

      <div className="lp-actions">
        <button className="btn small" onClick={readKakei} disabled={busy}>
          家計アプリから下書きを読む
        </button>
        {!saved && !dirty && <span className="small muted">まだ金額を入れていません</span>}
      </div>
      {kakeiError && (
        <p className="lp-error" role="alert">
          {kakeiError}
        </p>
      )}
      {draft && (
        <p className="lp-draft-note small" role="status">
          家計アプリの {draft.asOf} の残高と、{draft.from}〜{draft.to} の12か月の合計で欄を埋めました。まだ残していません。生活費には、今払っている教育費も入っています。下の学校で数える分を引いてから残してください。
        </p>
      )}

      <h3 className="lp-h3">今の残高</h3>
      <div className="lp-form">
        {yenField("cash", "現金・預金")}
        {yenField("reserves", "積立")}
        {yenField("investments", "運用")}
        {yenField("loans", "借入(引く)")}
      </div>

      <h3 className="lp-h3">毎年のお金</h3>
      <div className="lp-form">
        {yenField("income", "年間の手取り(世帯)")}
        {yenField("living", "年間の生活費(教育費を除く)")}
        <label className="lp-field lp-narrow">
          手取りが止まる年齢
          <span className="lp-yen">
            <input inputMode="numeric" value={form.retireAge} onChange={(e) => set({ retireAge: e.target.value.replace(/\D/g, "").slice(0, 2) })} aria-label="手取りが止まる年齢" />歳
          </span>
        </label>
      </div>

      {adults.length > 0 && (
        <>
          <h3 className="lp-h3">年金(年額)</h3>
          <div className="lp-form">
            {adults.map((p) => {
              const v = form.pensions[String(p.id)] ?? { annual: "", startAge: "65" };
              const put = (patch: Partial<typeof v>) => set({ pensions: { ...form.pensions, [String(p.id)]: { ...v, ...patch } } });
              return (
                <div key={p.id} className="lp-pension">
                  <label className="lp-field">
                    {p.name}
                    <span className="lp-yen">
                      <input inputMode="decimal" value={v.annual} onChange={(e) => put({ annual: e.target.value })} aria-label={`${p.name}の年金の年額`} placeholder="0" />
                      万円
                    </span>
                  </label>
                  <label className="lp-field lp-narrow">
                    受け取り始め
                    <span className="lp-yen">
                      <input inputMode="numeric" value={v.startAge} onChange={(e) => put({ startAge: e.target.value.replace(/\D/g, "").slice(0, 2) })} aria-label={`${p.name}の年金を受け取り始める年齢`} />歳
                    </span>
                  </label>
                </div>
              );
            })}
          </div>
          <p className="small muted">年金の見込み額は、ねんきん定期便かねんきんネットで確かめられます。</p>
        </>
      )}

      {kids.length > 0 && (
        <>
          <h3 className="lp-h3">学校(書いていない学校は公立)</h3>
          <table className="lp-school">
            <thead>
              <tr>
                <th scope="col">子</th>
                {STAGES.map((st) => (
                  <th key={st} scope="col">
                    {STAGE_LABEL[st]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {kids.map((p) => {
                const v = form.schools[String(p.id)] ?? {};
                const put = (st: Stage, kind: SchoolKind) => set({ schools: { ...form.schools, [String(p.id)]: { ...v, [st]: kind } } });
                return (
                  <tr key={p.id}>
                    <th scope="row">{p.name}</th>
                    {STAGES.map((st) => (
                      <td key={st}>
                        <select value={v[st] ?? "public"} onChange={(e) => put(st, e.target.value as SchoolKind)} aria-label={`${p.name}の${STAGE_LABEL[st]}`}>
                          {SCHOOL_KINDS.map((k) => (
                            <option key={k} value={k}>
                              {KIND_LABEL[k]}
                            </option>
                          ))}
                        </select>
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="small muted">教育費の既定額: {EDUCATION_SOURCE}。小学校から高校は、塾・習い事を含む1年の平均です。大学は授業料と、1年目の入学料です。</p>
        </>
      )}

      <div className="lp-actions">
        <button className="btn primary small" onClick={save} disabled={busy || !dirty}>
          残す
        </button>
        {dirty && (
          <button className="btn small" onClick={reset} disabled={busy}>
            残した値に戻す
          </button>
        )}
        {dirty && <span className="small muted">まだ残していません。見通しは入力中の値で出しています</span>}
      </div>
      {errors.length > 0 && (
        <p className="lp-error" role="alert">
          読めない欄があります: {errors.join("・")}
        </p>
      )}

      {low && active && (
        <div className="lp-money-sum" aria-label="見通しのまとめ">
          {planName && <p className="small lp-plan-note">年表とこのまとめは、働き方の案「{planName}」で出しています。</p>}
          <p>
            残高が一番少ないのは <b>{low.year}年</b>
            {anchor ? `(${anchor.name} ${low.year - birthYearOf(anchor)}歳)` : ""}の <b>{manLabel(low.balance)}</b>です。
          </p>
          {firstMinus ? (
            <p className="lp-error">
              {firstMinus.year}年に残高がマイナスになります。年表の各年の「お金」で、教育費の山を確かめてください。
            </p>
          ) : (
            <p className="small muted">見通しの間、残高はマイナスになりません。</p>
          )}
        </div>
      )}
    </section>
  );
}
