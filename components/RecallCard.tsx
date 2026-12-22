"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import DayNoteField, { useDayNote } from "./DayNote";
import { fmtShort } from "./dates";
import type { RecallCard as Card } from "@/lib/recall";

const WEEK = ["日", "月", "火", "水", "木", "金", "土"];
const label = (day: string) => `${fmtShort(day)}(${WEEK[new Date(`${day}T00:00:00`).getDay()]})`;
const post = (day: string, what: "seen" | "closed") =>
  fetch("/api/recall", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ day, what }) }).catch(() => null);

/**
 * ホームの「きのうの会話」(#1215)。会話を毎日思い出すための札で、1日1枚だけ出す。
 * 初めて開いた時は、まとめをそのまま出す。1度見た後は1行にたたむ(今日やる事を下へ押しやらない)。閉じたら、その日はもう出さない
 */
export default function RecallCard({ today }: { today: string }) {
  const [card, setCard] = useState<Card | null>(null);
  // 書きかけがある間は、読み直しで消さない
  const writing = useRef(false);
  const load = useCallback(async () => {
    if (writing.current) return;
    const res = await fetch("/api/recall").catch(() => null);
    if (!res?.ok) return; // 読めなくても、ホームはそのまま使える
    const { card: next } = (await res.json()) as { card: Card | null };
    if (writing.current) return;
    // 開いたままの札は、同じ日の物なら作り直さない(読んでいる途中で、たたまれないように)
    setCard((cur) => (cur && next && cur.day === next.day && cur.text === next.text ? cur : next));
  }, []);
  useEffect(() => {
    void load();
    // アプリを開いたまま次の日になる・朝のまとめが後から届く時のため、画面に戻った時に読み直す
    const onVisible = () => document.visibilityState === "visible" && void load();
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [load, today]);
  if (!card) return null;
  return <Body key={`${card.day}:${card.text}`} card={card} onWriting={(v) => (writing.current = v)} onClosed={() => setCard(null)} />;
}

function Body({ card, onWriting, onClosed }: { card: Card; onWriting: (v: boolean) => void; onClosed: () => void }) {
  const [open, setOpen] = useState(!card.seen);
  const [closing, setClosing] = useState(false);
  const note = useDayNote(card.day, card.note);
  const dirty = note.dirty;
  useEffect(() => {
    onWriting(dirty);
    return () => onWriting(false);
  }, [dirty, onWriting]);
  useEffect(() => {
    if (!card.seen) void post(card.day, "seen");
  }, [card.day, card.seen]);
  const close = async () => {
    setClosing(true);
    // 書きかけを残してから閉じる。残せなければ、閉じずに知らせる
    if (!(await note.save())) {
      setOpen(true);
      setClosing(false);
      return;
    }
    void post(card.day, "closed");
    onClosed();
  };
  return (
    <section className={`recall ${open ? "open" : "folded"}`} aria-label="きのうの会話">
      <div className="recall-head">
        <button type="button" className="recall-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="recall-mark" aria-hidden="true">
            {open ? "▾" : "▸"}
          </span>
          <span className="recall-title">きのうの会話</span>
          <span className="recall-day">{label(card.day)}</span>
        </button>
        <button type="button" className="link-btn recall-close" disabled={closing} onClick={() => void close()}>
          閉じる
        </button>
      </div>
      {open && (
        <>
          <p className="recall-text">{card.text}</p>
          <Link href="/voice" className="recall-more">
            聞き取りの画面で、会話を開く
          </Link>
          <DayNoteField note={note} />
        </>
      )}
    </section>
  );
}
