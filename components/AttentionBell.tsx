"use client";

import { useEffect, useRef, useState } from "react";
import ActivityBell from "./ActivityBell";
import QuestionBell from "./QuestionBell";
import { KeyboardInset } from "./useKeyboardInset";
import { useLayer } from "./useLayer";

type Tab = "question" | "activity";

const TABS: { id: Tab; label: string }[] = [
  { id: "question", label: "質問" },
  { id: "activity", label: "履歴" },
];

/**
 * 「要対応」ベル: AIからの質問と更新履歴。
 * バッジは未回答の質問の件数だけ。締切超過はホームの「締切超過」グループで見えるので数えない。
 * 履歴は未読の点だけ
 */
export default function AttentionBell() {
  const [open, setOpen] = useState(false);
  // 開いている間は画面の上の層として積む(キーと Escape は一番上の層だけが受ける)
  const isTopLayer = useLayer(open);
  const [tab, setTab] = useState<Tab>("question");
  const [counts, setCounts] = useState<Record<Tab, number>>({ question: 0, activity: 0 });
  const ref = useRef<HTMLDivElement>(null);

  const setCount = (id: Tab) => (n: number) =>
    setCounts((c) => (c[id] === n ? c : { ...c, [id]: n }));

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      // トースト(完了の取り消し)を押してもベルは閉じない。箱の上に出しているため
      if ((e.target as HTMLElement).closest?.(".app-toasts")) return;
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isTopLayer()) setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const toggle = () => {
    if (!open) {
      // 開く時は「判断が要る物」があるタブを先に見せる
      setTab(counts.question > 0 ? "question" : "activity");
    }
    setOpen((v) => !v);
  };

  const badge = counts.question;
  const embed = (id: Tab) => ({
    embedded: true,
    visible: open && tab === id,
    onClose: () => setOpen(false),
    onRequestOpen: () => {
      setTab(id);
      setOpen(true);
    },
    onCount: setCount(id),
  });

  return (
    <div className="bell-wrap attention-bell" ref={ref}>
      <button
        className="bell-btn"
        title="AIからの質問と更新履歴"
        aria-label={`要対応${badge > 0 ? ` ${badge}件` : ""}`}
        onClick={toggle}
      >
        <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M8 2a4 4 0 0 0-4 4v2.5L2.5 11h11L12 8.5V6a4 4 0 0 0-4-4Z" />
          <path d="M6.5 13.5a1.5 1.5 0 0 0 3 0" />
        </svg>
        {badge > 0 ? (
          <span className="bell-badge question">
            {badge > 99 ? "99+" : badge}
          </span>
        ) : (
          counts.activity > 0 && <span className="bell-dot-unread" aria-hidden />
        )}
      </button>
      {/* 外側のタップは背景で受け止めて閉じるだけにする(下の行を誤って開かない) */}
      {open && <div className="bell-backdrop" onClick={() => setOpen(false)} aria-hidden />}
      {/* 開いている間はキーボードの高さを測り、自由回答の欄がキーボードに隠れないよう箱を持ち上げる */}
      {open && <KeyboardInset />}
      {/* タブと中身を1つの箱に入れる。モバイルでは箱ごと画面下に出し、回答の選択肢を親指の届く位置に置く */}
      <div className={`attention-pop ${open ? "open" : ""}`}>
        {open && (
          <div className="attention-tabs" role="tablist">
            {TABS.map((t) => (
              <button
                key={t.id}
                role="tab"
                aria-selected={tab === t.id}
                className={tab === t.id ? "on" : ""}
                onClick={() => setTab(t.id)}
              >
                {t.label}
                {t.id !== "activity" && counts[t.id] > 0 && <span className="nav-count">{counts[t.id]}</span>}
              </button>
            ))}
          </div>
        )}
        {/* 2つとも常にマウントしておく(件数の取得、通知・行リンクからの呼び出しを受けるため) */}
        <QuestionBell {...embed("question")} />
        <ActivityBell {...embed("activity")} />
      </div>
    </div>
  );
}
