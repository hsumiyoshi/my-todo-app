"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import type { MapBranch, MapTheme } from "@/lib/mindMap";
import type { PathLink } from "@/lib/pathRules";
import { newRefSeen, refNodes } from "./CommentBody";
import { FRAME_COLORS } from "./FrameCard";
import { PathLinks } from "./PathPage";
import { REFRESH_EVENT } from "./QuickAdd";
import { GistLines } from "./RefPeekHost";
import { openTask } from "./taskActions";

/**
 * 頭の地図(#1744)。やりたい事(テーマ)ごとに、話のまとまりを縦に並べる。
 * 畳んだ行に「次に決まれば進む事」を出す。何をつぶせば何が進むのかを、押さずに上から読めるようにする。
 * 押すと、3行・残りのタスク・分かれた話と合流した話が開く
 */
interface Data {
  themes: MapTheme[];
  categories: { id: string; name: string }[];
  /** どの計画にも出ない道筋(#1757) */
  paths?: PathLink[];
}
export interface MapGoals {
  year: Map<string, string>;
  week: Map<string, string>;
}

function Branch({ b }: { b: MapBranch }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="map-branch">
      <button type="button" className="map-branch-head" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="map-branch-row">
          <span className="map-branch-name">{b.name}</span>
          <span className="map-tags">
            {b.stuck && <span className="map-tag stuck">今の詰まり</span>}
            <span className={`map-tag ${b.who.tone}`}>{b.who.label}</span>
          </span>
        </span>
        {/* 開いた時は、下の3行に同じ物が出る */}
        {b.next && !open && (
          <span className="map-branch-next">
            次: {b.next.text}
            {b.next.seq !== null && ` #${b.next.seq}`}
          </span>
        )}
      </button>
      {open && (
        <div className="map-branch-body">
          <GistLines
            gist={{ purpose: b.purpose, decided: b.decided, next: b.next?.text ?? null }}
            nextRef={
              b.next && b.next.seq !== null && b.next.id ? (
                <button type="button" className="link-btn map-next-open" onClick={() => openTask(b.next!.id, undefined, b.leaves.map((x) => x.id))}>
                  #{b.next.seq} を開く
                </button>
              ) : undefined
            }
          />
          <PathLinks paths={b.paths} />
          {b.stuck && (
            <p className="map-stuck">
              今の詰まり: {refNodes(`#${b.stuck.seq}`, newRefSeen())}
            </p>
          )}
          <ul className="map-leaves">
            {b.leaves.map((l) => (
              <li key={l.id}>
                <button type="button" className="map-leaf" onClick={() => openTask(l.id, undefined, b.leaves.map((x) => x.id))}>
                  <span className={`map-tag ${l.tone}`}>{l.label}</span>
                  <span className="map-leaf-title">
                    <span className="map-leaf-no">#{l.seq}</span> {l.title}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {b.done > 0 && <p className="map-done">済んだタスク {b.done}件</p>}
          {b.links.map((l) => (
            <p key={l} className="map-link">
              ⤷ {refNodes(l, newRefSeen())}
            </p>
          ))}
        </div>
      )}
    </li>
  );
}

function Theme({ t, color, goals }: { t: MapTheme; color: string; goals: MapGoals | null }) {
  const href = `/themes/${t.id ?? "none"}`;
  const pct = t.total ? Math.round((t.done / t.total) * 100) : 0;
  return (
    <section className={`theme-card ${color}`} aria-label={t.name}>
      <Link href={href} className="theme-card-head">
        <span className="theme-card-name">{t.name}</span>
        {goals && t.id && (
          <span className="theme-card-goals">
            <span>今年: {goals.year.get(t.id) ?? "まだ書いていません"}</span>
            <span>今週: {goals.week.get(t.id) ?? "当たる節目はありません"}</span>
          </span>
        )}
        {t.total > 0 && (
          <span className="theme-meter">
            <span className="theme-meter-track" aria-hidden>
              <span className="theme-meter-fill" style={{ width: `${pct}%` }} />
            </span>
            <span>
              済み {t.done} / {t.total}
            </span>
          </span>
        )}
      </Link>
      {t.branches.length > 0 ? (
        <ul className="map-branches">
          {t.branches.map((b) => (
            <Branch key={b.key} b={b} />
          ))}
        </ul>
      ) : (
        <p className="theme-empty">走っている計画はありません</p>
      )}
      {t.singles > 0 && (
        <Link href={href} className="map-singles">
          計画に入っていないタスク {t.singles}件
          {t.singlesYours > 0 && <span className="map-singles-yours">(あなたが決める物 {t.singlesYours}件)</span>}
        </Link>
      )}
    </section>
  );
}

export default function MindMap({ goals }: { goals: MapGoals | null }) {
  const [data, setData] = useState<Data | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/themes/map");
      if (!res.ok) throw new Error(String(res.status));
      setData((await res.json()) as Data);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    void load();
    window.addEventListener(REFRESH_EVENT, load);
    return () => window.removeEventListener(REFRESH_EVENT, load);
  }, [load]);

  if (!data) return <p className="theme-empty">{failed ? "読み込めませんでした。接続を確かめてください" : "読み込み中…"}</p>;
  const decide = data.themes.reduce((n, t) => n + t.branches.filter((b) => b.who.decide).length, 0);
  const singles = data.themes.reduce((n, t) => n + t.singlesYours, 0);
  return (
    <>
      <p className="map-sum">
        {decide > 0 ? (
          <>
            あなたが決めると進む計画が、<b>{decide}つ</b>あります。
          </>
        ) : (
          "あなたの答えを待つ計画は、ありません。"
        )}
        {singles > 0 && <>計画の外にも、あなたが決める物が{singles}件あります。</>}
        計画を押すと、経緯とタスクが開きます。
      </p>
      <div className="theme-list">
        {data.themes.map((t) => {
          const i = data.categories.findIndex((c) => c.id === t.id);
          return <Theme key={t.id ?? "none"} t={t} color={i < 0 ? "" : `frame-c${i % FRAME_COLORS}`} goals={goals} />;
        })}
      </div>
      {!!data.paths?.length && (
        <section aria-labelledby="map-paths">
          <h3 id="map-paths" className="theme-sec">
            計画の外の道筋
          </h3>
          <PathLinks paths={data.paths} />
        </section>
      )}
    </>
  );
}
