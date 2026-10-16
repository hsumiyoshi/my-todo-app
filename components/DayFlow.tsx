"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { Condition, Day } from "@/lib/days";
import FeedbackCard from "./FeedbackCard";
import Recorder from "./Recorder";

const CONDITIONS: { id: Condition; label: string }[] = [
  { id: "good", label: "よい" },
  { id: "normal", label: "ふつう" },
  { id: "tired", label: "寝不足" },
];

/**
 * 1日の流れ。状態ごとに、今やることだけを出す。
 * 調子 → 前の要点の言い直し → 今日の問い → 送る → 「なぜ」 → 送る → 返り
 */
export default function DayFlow({ day }: { day: Day }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const rec = (kind: "recall" | "answer" | "why") => day.recordings.find((r) => r.kind === kind);
  const refresh = () => router.refresh();

  const post = async (path: string, body?: unknown) => {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/days/${day.date}/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(typeof data.error === "string" ? data.error : "うまくいきませんでした。もう一度押してください");
        return;
      }
      refresh();
    } catch {
      setError("送れませんでした。つながっているか確かめてください");
    } finally {
      setBusy(false);
    }
  };

  const tired = day.condition === "tired";
  const needRecall = !!day.recallCue;
  const ready =
    day.status === "ready" &&
    (tired ? !!rec(needRecall ? "recall" : "answer") : (!needRecall || !!rec("recall")) && !!rec("answer"));

  return (
    <div className="flow">
      <section className="card question" aria-label="今日の問い">
        <div className="q-meta">
          <span className={`chip material-${day.material}`}>{day.materialLabel}</span>
          {day.source && <span className="q-source">{day.source}</span>}
        </div>
        <p className="q-text">{day.question}</p>
      </section>

      {day.status === "ready" && (
        <>
          <section className="card" aria-label="今日の調子">
            <h2>今日の調子</h2>
            <div className="chips" role="group" aria-label="調子">
              {CONDITIONS.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className={`chip-btn ${day.condition === c.id ? "on" : ""}`}
                  aria-pressed={day.condition === c.id}
                  disabled={busy}
                  onClick={() => void post("condition", { condition: c.id })}
                >
                  {c.label}
                </button>
              ))}
            </div>
            {tired && <p className="hint">寝不足の日は、1分の言い直しだけで終わります。</p>}
          </section>

          {needRecall && (
            <section className="card" aria-label="言い直し">
              <h2>前の要点を言い直す</h2>
              <p className="hint">「{day.recallCue}」の要点を、見ずに言い直してください。</p>
              <Recorder date={day.date} kind="recall" label="言い直し(1分)" targetSec={60} existing={rec("recall")} onSaved={refresh} />
            </section>
          )}

          {(!tired || !needRecall) && (
            <section className="card" aria-label="今日の答え">
              <h2>今日の問いに答える</h2>
              <Recorder date={day.date} kind="answer" label="答え(1分)" targetSec={60} existing={rec("answer")} onSaved={refresh} />
            </section>
          )}

          <button type="button" className="btn primary send" disabled={!ready || busy} onClick={() => void post("submit")}>
            {busy ? "送っています…" : "送る"}
          </button>
        </>
      )}

      {day.status === "waiting_why" && <p className="card waiting">送りました。「なぜ」が届くと通知します(数分〜1時間)。</p>}

      {day.status === "why_ready" && (
        <>
          <section className="card why" aria-label="なぜ">
            <h2>なぜ?</h2>
            <p className="q-text">{day.why}</p>
            <Recorder date={day.date} kind="why" label="答え(1分)" targetSec={60} existing={rec("why")} onSaved={refresh} />
          </section>
          <button type="button" className="btn primary send" disabled={!rec("why") || busy} onClick={() => void post("submit")}>
            {busy ? "送っています…" : "送る"}
          </button>
        </>
      )}

      {day.status === "waiting_feedback" && <p className="card waiting">送りました。返りが届くと通知します。</p>}

      {day.status === "done" && day.feedback && <FeedbackCard feedback={day.feedback} />}

      {day.why && day.status !== "why_ready" && (
        <p className="why-past">
          <b>なぜ?</b> {day.why}
        </p>
      )}

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
