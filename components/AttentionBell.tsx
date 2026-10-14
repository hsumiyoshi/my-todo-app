"use client";

import { useEffect, useRef, useState } from "react";
import ActivityBell from "./ActivityBell";
import QuestionBell from "./QuestionBell";
import { KeyboardInset } from "./useKeyboardInset";
import { useLayer } from "./useLayer";
import { PHONE_MQ } from "./phone";

/** メニューから「要対応」を開く合図(スマホ。#206) */
export const OPEN_ATTENTION_EVENT = "todo:open-attention";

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
export default function AttentionBell({
  inMenu = false,
  onCounts,
}: {
  /** スマホのメニューに置く物。ボタンを出さず、メニューの項目から開く(右上のベルはスマホでは出さない。#206) */
  inMenu?: boolean;
  onCounts?: (c: { question: number; activity: number }) => void;
} = {}) {
  const [open, setOpen] = useState(false);
  // スマホかどうか。スマホでは右上のベルの代わりに、メニューの中の物だけを動かす(同じ物が2つ動かないように)
  const [phone, setPhone] = useState<boolean | null>(null);
  useEffect(() => {
    const mq = window.matchMedia(PHONE_MQ);
    const on = () => setPhone(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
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

  useEffect(() => {
    onCounts?.(counts);
  }, [counts, onCounts]);
  // メニューの項目から開く
  useEffect(() => {
    if (!inMenu) return;
    const onOpen = () => {
      setTab(counts.question > 0 ? "question" : "activity");
      setOpen(true);
    };
    window.addEventListener(OPEN_ATTENTION_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_ATTENTION_EVENT, onOpen);
  }, [inMenu, counts.question]);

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

  // 画面の幅が分かるまでは出さない。スマホはメニューの中の物、PCは右上の物だけを出す
  if (phone === null || (inMenu ? !phone : phone)) return null;

  return (
    <div className={`bell-wrap attention-bell${inMenu ? " in-menu" : ""}`} ref={ref}>
      {/* メニューの中では、開くのはメニューの項目。ボタンは描かない(hidden は .bell-btn の display に負けて下端に出ていた) */}
      {!inMenu && <button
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
      </button>}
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
            {/* 閉じる操作を目に見える形で置く(外を押す・Escape だけでは閉じ方が分からなかった。#209) */}
            <button type="button" className="attention-close" onClick={() => setOpen(false)} aria-label="質問と履歴を閉じる">
              ✕
            </button>
          </div>
        )}
        {/* 2つとも常にマウントしておく(件数の取得、通知・行リンクからの呼び出しを受けるため) */}
        <QuestionBell {...embed("question")} />
        <ActivityBell {...embed("activity")} />
      </div>
    </div>
  );
}
