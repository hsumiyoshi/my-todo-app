"use client";

import { useEffect, useState } from "react";
import AttentionBell from "./AttentionBell";
import { applyPattern, useReference } from "./ReferenceHint";
import ExternalLink from "./ExternalLink";

/**
 * 逆引きリファレンスのページ。場面の目次から飛び、型を当てたら記録する。
 * 文字で絞ると、型・一言・出典のどれかに含む物だけを出す(パレットからもここへ来る)
 */
export default function ReferenceView() {
  const scenes = useReference();
  const [q, setQ] = useState("");
  // パレットから「#scene-3」で来た時に、その場面まで送る(読み込みの後)
  useEffect(() => {
    if (!scenes) return;
    const go = () => {
      if (window.location.hash) document.getElementById(window.location.hash.slice(1))?.scrollIntoView({ block: "start" });
    };
    go();
    window.addEventListener("hashchange", go);
    return () => window.removeEventListener("hashchange", go);
  }, [scenes]);

  const needle = q.trim().toLowerCase();
  const match = (s: string | undefined) => !!s && s.toLowerCase().includes(needle);
  const shown = (scenes ?? [])
    .map((sc) => ({
      ...sc,
      items: needle ? sc.items.filter((i) => match(i.pattern) || match(i.note) || match(i.source) || match(sc.title) || match(sc.when)) : sc.items,
    }))
    .filter((sc) => sc.items.length > 0);
  const unused = (scenes ?? []).flatMap((s) => s.items).filter((i) => i.uses === 0).length;
  const total = (scenes ?? []).flatMap((s) => s.items).length;

  return (
    <>
      <div className="page-header">
        <h1 className="view-title">リファレンス</h1>
        <div className="header-tools">
          <AttentionBell />
        </div>
      </div>
      {scenes === null ? (
        <div className="empty">読み込み中…</div>
      ) : scenes.length === 0 ? (
        <div className="empty">まだ入っていません。事業AIが set_reference で入れると出ます</div>
      ) : (
        <div className="ref-page">
          <p className="ref-lead">
            節目で場面を1つ開き、型を1つ当てて記録する。まだ当てていない型は {unused}/{total} 件。
          </p>
          <input
            className="ref-search"
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="やりたいこと・言葉で引く(例: 決める・提案・夜)"
            aria-label="リファレンスを引く"
          />
          {!needle && (
            <nav className="ref-toc" aria-label="場面">
              {scenes.map((sc) => (
                <a key={sc.no} href={`#scene-${sc.no}`}>
                  <span className="ref-toc-no">場面{sc.no}</span> {sc.title}
                  {sc.when && <span className="ref-toc-when">{sc.when}</span>}
                </a>
              ))}
            </nav>
          )}
          {shown.length === 0 && <div className="empty">「{q}」に合う型はありません</div>}
          {shown.map((sc) => (
            <section key={sc.no} id={`scene-${sc.no}`} className="ref-scene">
              <h2>
                場面{sc.no}: {sc.title}
              </h2>
              {sc.when && <p className="ref-when">{sc.when}</p>}
              <ul className="ref-list">
                {sc.items.map((it) => (
                  <li key={it.pattern} className="ref-item">
                    <div className="ref-item-main">
                      <div className="ref-item-pattern">{it.pattern}</div>
                      <div className="ref-item-note">{it.note}</div>
                      <div className="ref-item-meta">
                        {it.url ? (
                          <ExternalLink href={it.url} copy={false}>
                            {it.source ?? "出典"}
                          </ExternalLink>
                        ) : (
                          it.source
                        )}
                        <span className={`ref-uses ${it.uses === 0 ? "zero" : ""}`}>当てた {it.uses}回</span>
                      </div>
                    </div>
                    <button type="button" className="btn small" onClick={() => void applyPattern(sc.no, it.pattern)}>
                      当てた
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </>
  );
}
