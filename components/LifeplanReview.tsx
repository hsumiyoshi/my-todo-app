"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { showToast } from "./taskActions";
import type { LifePerson } from "@/lib/lifeplan/model";
import { reviewPeople, TIME_KEYS, TIME_LABEL, timeTotal, WEEK_HOURS, type ReviewQuestion, type ReviewYear, type TimeKey, type TimeUse } from "@/lib/lifeplan/reviewModel";

/**
 * ライフプランの棚卸し(#494)。年に1回、同じ問いに答え、前の年の答えと並べて見る。1週間の時間の使い方も残す。
 * 問いは人間が貼る(開発AIは問いの元の文を読まない)。配偶者の分は、人間が代わりに入れる。答えは人間の画面だけが読む
 */

async function put(url: string, body: unknown): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  const res = await fetch(url, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
  const data = ((await res?.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  return { ok: !!res?.ok, data };
}

/** 問いを直す欄。並び替え・外す・まとめて貼る */
function QuestionEditor({ initial, onSaved, onCancel }: { initial: ReviewQuestion[]; onSaved: () => Promise<void>; onCancel?: () => void }) {
  const [items, setItems] = useState(initial.filter((q) => !q.retired).map((q) => ({ id: q.id as number | null, text: q.text })));
  const [paste, setPaste] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const move = (i: number, d: -1 | 1) =>
    setItems((xs) => {
      const j = i + d;
      if (j < 0 || j >= xs.length) return xs;
      const next = [...xs];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  // 貼った文は1行1問。頭の「1.」「Q1」「・」などの番号と記号は落とす
  const pasted = paste
    .split("\n")
    .map((l) => l.replace(/^\s*(?:Q?\d+[.．、)）:：]?|[・\-*●○■□]+)\s*/i, "").trim())
    .filter(Boolean);
  const save = async () => {
    setBusy(true);
    const { ok, data } = await put("/api/lifeplan/review/questions", { questions: [...items, ...pasted.map((text) => ({ id: null, text }))] });
    setBusy(false);
    if (!ok) {
      setError(String(data.error ?? "問いを残せませんでした。もう一度押してください"));
      return;
    }
    setError(null);
    setPaste("");
    showToast({ text: "問いを残しました" });
    await onSaved();
  };
  return (
    <div className="lp-qedit">
      {items.length > 0 && (
        <ol className="lp-qedit-list">
          {items.map((q, i) => (
            <li key={q.id ?? `new${i}`}>
              <input value={q.text} onChange={(e) => setItems((xs) => xs.map((x, k) => (k === i ? { ...x, text: e.target.value } : x)))} aria-label={`問い${i + 1}`} maxLength={300} />
              <span className="lp-qedit-tools">
                <button className="lp-link small" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`問い${i + 1}を上へ`}>
                  上へ
                </button>
                <button className="lp-link small" onClick={() => move(i, 1)} disabled={i === items.length - 1} aria-label={`問い${i + 1}を下へ`}>
                  下へ
                </button>
                <button className="lp-link small" onClick={() => setItems((xs) => xs.filter((_, k) => k !== i))} aria-label={`問い${i + 1}を外す`}>
                  外す
                </button>
              </span>
            </li>
          ))}
        </ol>
      )}
      <label className="lp-field">
        {items.length === 0 ? "問いを貼る(1行に1問)" : "問いを足す(1行に1問)"}
        <textarea className="lp-note" value={paste} onChange={(e) => setPaste(e.target.value)} rows={items.length === 0 ? 6 : 2} aria-label="問いを貼る" placeholder={"この1年で一番うれしかったことは?\nこの1年でやめたことは?"} />
      </label>
      {pasted.length > 0 && <p className="small muted">{pasted.length}問を足します</p>}
      <p className="small muted">外した問いは、前の年の答えを読めるように残ります。</p>
      <div className="lp-actions">
        <button className="btn primary small" onClick={save} disabled={busy || (items.length === 0 && pasted.length === 0)}>
          問いを残す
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

export default function LifeplanReview({ people, thisYear }: { people: LifePerson[]; thisYear: number }) {
  const answerers = useMemo(() => reviewPeople(people), [people]);
  const [year, setYear] = useState(thisYear);
  const [who, setWho] = useState<number | null>(answerers[0]?.id ?? null);
  const [data, setData] = useState<ReviewYear | null>(null);
  const [editingQ, setEditingQ] = useState(false);
  const [hours, setHours] = useState<Record<TimeKey, string>>(() => Object.fromEntries(TIME_KEYS.map((k) => [k, ""])) as Record<TimeKey, string>);

  useEffect(() => setYear(thisYear), [thisYear]);
  useEffect(() => {
    if (who === null || !answerers.some((p) => p.id === who)) setWho(answerers[0]?.id ?? null);
  }, [answerers, who]);

  const load = useCallback(async () => {
    const res = await fetch(`/api/lifeplan/review?year=${year}`, { cache: "no-store" }).catch(() => null);
    if (res?.ok) setData((await res.json()) as ReviewYear);
  }, [year]);
  useEffect(() => {
    void load();
  }, [load]);

  // 年を替えた直後は、前に開いた年の中身が残っている。開いた年の中身が届くまで出さない(古い答えの欄に書くと、別の年に残るため)
  const view = data && data.year === year ? data : null;
  const key = who === null ? "" : String(who);
  const mine = view?.answers[key] ?? {};
  const before = view?.prev[key] ?? {};
  const savedTime = useMemo(() => view?.time[key] ?? {}, [view, key]);
  const prevTime: TimeUse = view?.prevTime[key] ?? {};
  // 残した値が届いた時に、欄へ写す。打っている途中の欄は、上書きしない。
  // 1つ目の欄を離れると保存と読み直しが走り、その間に2つ目の欄へ打った数字が、読み直した値(空)で消えていた。
  // 打っている途中かは、前に届いた値と欄の文字が違うかで見分ける。年か人を替えた時は、全部の欄を写し直す
  const shownTime = useRef<{ of: string; saved: TimeUse }>({ of: "", saved: {} });
  useEffect(() => {
    const of = `${year}:${key}`;
    const text = (v: number | undefined) => (v === undefined ? "" : String(v));
    const { of: prevOf, saved: prev } = shownTime.current;
    shownTime.current = { of, saved: savedTime };
    setHours((typed) => Object.fromEntries(TIME_KEYS.map((k) => [k, prevOf !== of || typed[k] === text(prev[k]) ? text(savedTime[k]) : typed[k]])) as Record<TimeKey, string>);
  }, [savedTime, year, key]);

  const saveAnswer = async (qid: number, answer: string) => {
    if (who === null || (mine[String(qid)] ?? "") === answer.trim()) return;
    const { ok, data: d } = await put("/api/lifeplan/review/answers", { year, personId: who, questionId: qid, answer });
    if (!ok) {
      showToast({ text: String(d.error ?? "答えを残せませんでした"), tone: "error" });
      return;
    }
    await load();
  };
  const typedTime: TimeUse = Object.fromEntries(TIME_KEYS.flatMap((k) => (hours[k].trim() !== "" && Number.isFinite(Number(hours[k])) ? [[k, Number(hours[k])]] : []))) as TimeUse;
  const { total, diff } = timeTotal(typedTime);
  const saveTime = async () => {
    if (who === null) return;
    if (TIME_KEYS.every((k) => (savedTime[k] ?? null) === (hours[k].trim() === "" ? null : Number(hours[k])))) return;
    const { ok, data: d } = await put("/api/lifeplan/review/time", { year, personId: who, hours });
    if (!ok) {
      showToast({ text: String(d.error ?? "時間を残せませんでした"), tone: "error" });
      return;
    }
    await load();
  };

  if (answerers.length === 0) return null;
  const person = answerers.find((p) => p.id === who) ?? answerers[0];
  const active = (view?.questions ?? []).filter((q) => !q.retired);
  const retired = (view?.questions ?? []).filter((q) => q.retired);

  return (
    <section className="lp-card" aria-label="棚卸し">
      <div className="lp-roadmap-head">
        <h2 className="lp-h2">棚卸し</h2>
        <span className="lp-year-pick">
          <button className="lp-link small" onClick={() => setYear(year - 1)} aria-label="前の年">
            ◀
          </button>
          <b>{year}年</b>
          <button className="lp-link small" onClick={() => setYear(year + 1)} disabled={year >= thisYear} aria-label="次の年">
            ▶
          </button>
        </span>
      </div>
      <p className="lp-hint">年に1回、同じ問いに答えて、前の年の自分と比べます。答えは、あなたの画面だけが読めます。AI の鍵では読めません。</p>
      {answerers.length > 1 && (
        <div className="lp-who" role="group" aria-label="答える人">
          {answerers.map((p) => (
            <button key={p.id} className={`btn small ${p.id === person.id ? "primary" : ""}`} aria-pressed={p.id === person.id} onClick={() => setWho(p.id)}>
              {p.name}
            </button>
          ))}
        </div>
      )}
      {person.relation === "配偶者" && <p className="small muted">{person.name}の答えは、あなたが代わりに入れます。</p>}

      {!view ? (
        <p className="small muted">読み込んでいます</p>
      ) : active.length === 0 || editingQ ? (
        <>
          <h3 className="lp-h3">{active.length === 0 ? "まず問いを貼ってください" : "問いを直す"}</h3>
          <QuestionEditor
            initial={active}
            onSaved={async () => {
              // 読み直してから閉じる(閉じてから読むと、直す前の並びが一瞬出る)
              await load();
              setEditingQ(false);
            }}
            onCancel={active.length > 0 ? () => setEditingQ(false) : undefined}
          />
        </>
      ) : (
        <>
          <div className="lp-roadmap-head">
            <h3 className="lp-h3">
              {person.name}の{year}年({active.length}問)
            </h3>
            <button className="lp-link small" onClick={() => setEditingQ(true)}>
              問いを直す
            </button>
          </div>
          <ol className="lp-qa">
            {active.map((q, i) => (
              <li key={q.id}>
                <label className="lp-q" htmlFor={`lp-a-${q.id}`}>
                  Q{i + 1}. {q.text}
                </label>
                <textarea
                  id={`lp-a-${q.id}`}
                  className="lp-note"
                  rows={2}
                  defaultValue={mine[String(q.id)] ?? ""}
                  key={`${year}:${key}:${q.id}:${mine[String(q.id)] ?? ""}`}
                  onBlur={(e) => saveAnswer(q.id, e.target.value)}
                  placeholder="離れると残ります"
                />
                <p className="lp-prev small">
                  <span className="muted">{year - 1}年:</span> {before[String(q.id)] ?? <span className="muted">まだ答えていません</span>}
                </p>
              </li>
            ))}
          </ol>
          {retired.length > 0 && (
            <details className="lp-retired">
              <summary className="small">外した問いの答え({retired.length}問)</summary>
              <ul>
                {retired.map((q) => (
                  <li key={q.id} className="small">
                    <b>{q.text}</b>
                    {mine[String(q.id)] && (
                      <p>
                        <span className="muted">{year}年:</span> {mine[String(q.id)]}
                      </p>
                    )}
                    {before[String(q.id)] && (
                      <p>
                        <span className="muted">{year - 1}年:</span> {before[String(q.id)]}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}

      {view && (
        <>
          <h3 className="lp-h3">1週間の時間の使い方(時間/週)</h3>
          <div className="lp-form lp-time">
            {TIME_KEYS.map((k) => (
              <label key={k} className="lp-field lp-narrow">
                {TIME_LABEL[k]}
                <input
                  inputMode="decimal"
                  value={hours[k]}
                  onChange={(e) => setHours({ ...hours, [k]: e.target.value.replace(/[^\d.]/g, "") })}
                  onBlur={saveTime}
                  aria-label={`${TIME_LABEL[k]}の時間`}
                />
                <span className="small muted">{prevTime[k] !== undefined ? `${year - 1}年 ${prevTime[k]}` : `${year - 1}年 —`}</span>
              </label>
            ))}
          </div>
          <p className={`small ${diff !== 0 && total > 0 ? "lp-warn" : "muted"}`} aria-label="時間の合計">
            合計 {total}時間
            {total > 0 && (diff === 0 ? `(1週間の${WEEK_HOURS}時間ちょうど)` : diff < 0 ? `(1週間の${WEEK_HOURS}時間より${-diff}時間少ない)` : `(1週間の${WEEK_HOURS}時間より${diff}時間多い)`)}
          </p>
        </>
      )}
    </section>
  );
}
