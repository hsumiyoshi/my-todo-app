"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { fetchWithTimeout } from "./taskActions";
import { addDays, fmtShort } from "./dates";

/**
 * 週次レビューの最初の段(#380)。タスクやAIの報告を見る前に、3つの問いに自分の言葉で答える。
 * 答えは週ごとに残し(lib/reflections.ts)、前回の答えを問いの下に出す。AIの提案は出さない
 */

type Field = "concern" | "wish" | "letGo";
type Answers = Record<Field, string>;
type Saved = Answers & { week: string; updatedAt: string };

const QUESTIONS: { key: Field; label: string }[] = [
  { key: "concern", label: "今週いちばん気になっていることは何か" },
  { key: "wish", label: "それについて、自分はどうしたいか" },
  { key: "letGo", label: "やめること・減らすことは何か" },
];
const EMPTY: Answers = { concern: "", wish: "", letGo: "" };
/** 書く手が止まってから残すまでの間 */
const SAVE_MS = 1500;
/** 1つの答えの長さの上限(lib/reflections.ts の REFLECTION_MAX と同じ) */
const MAX_CHARS = 1000;

export default function WeeklyThink({ onNext }: { onNext: () => void }) {
  const router = useRouter();
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [week, setWeek] = useState("");
  const [answers, setAnswers] = useState<Answers>(EMPTY);
  const [previous, setPrevious] = useState<Saved | null>(null);
  const [saveState, setSaveState] = useState<"" | "saving" | "saved" | "failed">("");
  // 送っていない書き換えがあるか。送る途中に書き足した分は、送り終えてからもう一度送る
  const dirty = useRef(false);
  const timer = useRef(0);
  const latest = useRef({ week, answers });
  latest.current = { week, answers };
  // 送る順を守る(古い文が後から届いて、新しい文を上書きしない)
  const chain = useRef<Promise<boolean>>(Promise.resolve(true));

  const load = useCallback(async () => {
    setState("loading");
    try {
      const res = await fetchWithTimeout("/api/reflections");
      if (res.status === 401) {
        router.push("/login");
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      const data = (await res.json()) as { week: string; current: Saved | null; previous: Saved | null };
      setWeek(data.week);
      setAnswers(data.current ? { concern: data.current.concern, wish: data.current.wish, letGo: data.current.letGo } : EMPTY);
      setPrevious(data.previous);
      setState("ready");
    } catch {
      // 読めないまま書かせると、前に書いた答えを空で上書きしてしまう
      setState("failed");
    }
  }, [router]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = useCallback((): Promise<boolean> => {
    window.clearTimeout(timer.current);
    chain.current = chain.current.then(async () => {
      if (!dirty.current) return true;
      dirty.current = false;
      setSaveState("saving");
      const { week, answers } = latest.current;
      try {
        const res = await fetchWithTimeout("/api/reflections", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ week, ...answers }),
        });
        if (!res.ok) throw new Error(String(res.status));
        setSaveState(dirty.current ? "saving" : "saved");
        return true;
      } catch {
        dirty.current = true;
        setSaveState("failed");
        return false;
      }
    });
    return chain.current;
  }, []);

  // 画面を離れる時に、送っていない分を送る
  useEffect(() => {
    const flush = () => {
      if (!dirty.current) return;
      const { week, answers } = latest.current;
      void fetch("/api/reflections", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ week, ...answers }),
        keepalive: true,
      }).catch(() => {});
      dirty.current = false;
    };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      window.clearTimeout(timer.current);
      flush();
    };
  }, []);

  const change = (key: Field, value: string) => {
    setAnswers((a) => ({ ...a, [key]: value }));
    dirty.current = true;
    setSaveState("");
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void save(), SAVE_MS);
  };

  const finish = async () => {
    if (await save()) onNext();
  };

  if (state === "loading") return <div className="weekly-card">読み込み中…</div>;
  if (state === "failed") {
    return (
      <div className="weekly-card">
        <p>前に書いた答えを読み込めませんでした。電波を確かめて、読み直してください。</p>
        <div className="weekly-actions">
          <button className="btn primary" onClick={() => void load()}>
            読み直す
          </button>
          <button className="btn" onClick={onNext}>
            書かずに次へ
          </button>
        </div>
      </div>
    );
  }

  const written = QUESTIONS.some((q) => answers[q.key].trim() !== "");
  return (
    <div className="weekly-card weekly-think">
      <p className="weekly-think-lead">短くてかまいません。思ったことを、そのまま書きます。</p>
      {QUESTIONS.map((q) => (
        <label key={q.key} className="weekly-think-field">
          <span className="weekly-think-q">{q.label}</span>
          <textarea rows={3} maxLength={MAX_CHARS} value={answers[q.key]} onChange={(e) => change(q.key, e.target.value)} />
          {previous?.[q.key] && (
            <span className="weekly-think-prev">
              前回({fmtShort(previous.week)}〜{fmtShort(addDays(previous.week, 6))}の週): {previous[q.key]}
            </span>
          )}
        </label>
      ))}
      <p className="weekly-think-status" role="status">
        {saveState === "saving"
          ? "残しています…"
          : saveState === "saved"
            ? "残しました"
            : saveState === "failed"
              ? "残せませんでした。電波を確かめて、もう一度押してください"
              : ""}
      </p>
      <div className="weekly-actions">
        {written ? (
          <button className="btn primary" onClick={() => void finish()}>
            書いて次へ
          </button>
        ) : (
          <button className="btn" onClick={() => void save().then(onNext)}>
            今週は書かずに次へ
          </button>
        )}
        {/* 残せない時に、先へ進めないまま止めない。離れる時にもう一度送る */}
        {written && saveState === "failed" && (
          <button className="btn" onClick={onNext}>
            残せないまま次へ
          </button>
        )}
      </div>
    </div>
  );
}
