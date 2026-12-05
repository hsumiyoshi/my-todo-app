"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { openTask } from "./taskActions";
import { DueChip } from "./RowParts";
import type { WelcomeCard } from "@/lib/welcomeBack";

const WEEK = ["日", "月", "火", "水", "木", "金", "土"];
const STATUS_LABEL: Record<string, string> = { doing: "作業中", todo: "Todo", waiting: "判断待ち", backlog: "Backlog", inbox: "Inbox" };

/** 「12/4(木) 22:10」 */
function whenLabel(iso: string): string {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()}(${WEEK[d.getDay()]}) ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** 「1日と5時間前」「13時間前」 */
export function agoLabel(fromIso: string, toIso: string): string {
  const h = Math.floor((Date.parse(toIso) - Date.parse(fromIso)) / 3_600_000);
  const days = Math.floor(h / 24);
  const hours = h % 24;
  if (days === 0) return `${hours}時間前`;
  return hours ? `${days}日と${hours}時間前` : `${days}日前`;
}

/**
 * おかえりのまとめ(#1122 の A)。12時間以上あけて開いた時だけ、ホームの一番上に1枚出す。
 * 前に開いた時から、AI が出した報告・今のあなたの番・近づいた締切・最後に触っていたタスクを並べる。
 * 「閉じる」で、次に12時間以上あけて開くまで出さない。決まりは lib/welcomeBack.ts
 */
export default function WelcomeBack({ today }: { today: string }) {
  const [card, setCard] = useState<WelcomeCard | null>(null);
  useEffect(() => {
    let alive = true;
    fetch("/api/welcome-back")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { card?: WelcomeCard | null } | null) => {
        if (alive) setCard(d?.card ?? null);
      })
      .catch(() => {
        // 読めなくても、ホームはそのまま使える
      });
    return () => {
      alive = false;
    };
  }, []);
  if (!card) return null;
  const close = () => {
    setCard(null);
    void fetch("/api/welcome-back", { method: "POST" }).catch(() => {});
  };
  const turn = card.turn.review + card.turn.questions;
  return (
    <section className="welcome-back" aria-label="おかえりのまとめ">
      <div className="welcome-head">
        <span className="welcome-title">おかえりなさい</span>
        <span className="welcome-since">
          前に開いたのは {whenLabel(card.since)}({agoLabel(card.since, card.back)})
        </span>
        <button type="button" className="link-btn welcome-close" onClick={close}>
          閉じる
        </button>
      </div>
      <dl className="welcome-list">
        <dt>あなたの番</dt>
        <dd>
          {turn === 0 ? (
            "ありません"
          ) : (
            <Link href="/ai">
              報告 {card.turn.review}件・質問 {card.turn.questions}件
            </Link>
          )}
        </dd>
        <dt>AI の報告</dt>
        <dd>
          {card.reports.count === 0 ? (
            "前に開いた後は、ありません"
          ) : (
            <>
              前に開いた後に {card.reports.count}件
              <ul>
                {card.reports.items.map((t) => (
                  <li key={t.id}>
                    <button type="button" className="link-btn welcome-task" onClick={() => openTask(t.id)}>
                      {t.seq ? `#${t.seq} ` : ""}
                      {t.title}
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </dd>
        {card.due.length > 0 && (
          <>
            <dt>近づいた締切</dt>
            <dd>
              <ul>
                {card.due.map((t) => (
                  <li key={t.id}>
                    <DueChip date={t.dueDate} today={today} />{" "}
                    <button type="button" className="link-btn welcome-task" onClick={() => openTask(t.id)}>
                      {t.title}
                    </button>
                  </li>
                ))}
              </ul>
            </dd>
          </>
        )}
        {card.touched.length > 0 && (
          <>
            <dt>最後に触っていたタスク</dt>
            <dd>
              <ul>
                {card.touched.map((t) => (
                  <li key={t.id}>
                    <button type="button" className="link-btn welcome-task" onClick={() => openTask(t.id)}>
                      {t.title}
                    </button>
                    <span className="welcome-meta">({STATUS_LABEL[t.status] ?? t.status})</span>
                    {t.note ? (
                      <span className="welcome-digest">しおり: {t.note}</span>
                    ) : (
                      t.digest && <span className="welcome-digest">{t.digest}</span>
                    )}
                  </li>
                ))}
              </ul>
            </dd>
          </>
        )}
      </dl>
    </section>
  );
}
