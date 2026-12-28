"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { FATE_LABELS, NO_WHY, pathWhen, saysNoWhy, twigs, WHY_LABELS, type Fate, type PathIdea, type PathLink, type PathStepBody, type PathView, pathHref } from "@/lib/pathRules";
import { TextWithTaskRefs } from "./CommentBody";
import { REFRESH_EVENT } from "./QuickAdd";
import { openTask, showToast } from "./taskActions";

/**
 * 道筋(#1757)。なぜ今これをやっているかを、考えた順に読む。
 * 文が主で、線・番号・枝は文の左に添える。頭の「30秒で読む」は1段1行で、押すとその段へ動く。
 * スマホは、読んでいる段の番号を上に留める。広い画面は、30秒で読む欄を左に留める
 */

const MARK: Record<Fate, React.ReactNode> = {
  chosen: (
    <>
      <circle cx="10" cy="10" r="9.5" fill="currentColor" />
      <path d="M6 10.3l2.8 2.8 5.4-5.7" stroke="var(--surface)" strokeWidth="2.3" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  dropped: (
    <>
      <circle cx="10" cy="10" r="8.5" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M7 7l6 6M13 7l-6 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </>
  ),
  rest: (
    <>
      <circle cx="10" cy="10" r="8.5" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M7.4 6.5v7M12.6 6.5v7" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
    </>
  ),
  elsewhere: (
    <>
      <circle cx="10" cy="10" r="8.5" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M6 10h7.5M10.5 6.8l3.3 3.2-3.3 3.2" stroke="currentColor" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  open: (
    <>
      <circle cx="10" cy="10" r="8.5" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray="3.4 2.6" />
      <path d="M6.6 10h.01M10 10h.01M13.4 10h.01" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
    </>
  ),
};
const Mark = ({ fate, label }: { fate: Fate; label?: boolean }) => (
  <svg className={`path-mark ${fate}`} viewBox="0 0 20 20" {...(label ? { role: "img", "aria-label": FATE_LABELS[fate] } : { "aria-hidden": true })}>
    {MARK[fate]}
  </svg>
);
/** 「12/27 22:40」。今年でない時だけ、年も出す */
function fmtDateTime(iso: string): string {
  const d = new Date(iso);
  const year = d.getFullYear() === new Date().getFullYear() ? "" : `${d.getFullYear()}年 `;
  return `${year}${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
}
const T = ({ children }: { children: string }) => <TextWithTaskRefs text={children} />;

function Ideas({ ideas }: { ideas: PathIdea[] }) {
  return (
    <ul className="path-ideas">
      {ideas.map((i, k) => (
        <li key={k} className={`path-idea ${i.fate}`}>
          <h4>
            <Mark fate={i.fate} />
            <span>{i.name}</span>
            <span className="path-fate">{FATE_LABELS[i.fate]}</span>
          </h4>
          <p>
            <T>{i.what}</T>
          </p>
          {(i.why || saysNoWhy(i)) && (
            <p className="path-why">
              <b>{WHY_LABELS[i.fate]}</b>
              <T>{i.why ?? NO_WHY}</T>
            </p>
          )}
          {i.back && (
            <p className="path-why">
              <b>戻す時</b>
              <T>{i.back}</T>
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}

function Step({ s, no, path, last }: { s: PathStepBody; no: number; path: PathView; last: boolean }) {
  const [asked, setAsked] = useState<"no" | "sending" | "sent">("no");
  const here = last && path.open;
  const ask = async () => {
    setAsked("sending");
    try {
      const res = await fetch(`/api/paths/${path.id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ask: no }) });
      const j = (await res.json().catch(() => ({}))) as { task?: string; error?: string };
      if (!res.ok) throw new Error(j.error ?? "送れませんでした。接続を確かめてください");
      setAsked("sent");
      showToast({ text: `${j.task} の担当の AI に、${no}番目の話の書き直しを頼みました` });
    } catch (e) {
      setAsked("no");
      showToast({ text: e instanceof Error && e.message ? e.message : "送れませんでした", tone: "error" });
    }
  };
  const tasks = path.tasks.filter((t) => s.seqs.includes(t.seq));
  return (
    <section className={`path-step${here ? " here" : ""}`} id={`step-${no}`} aria-labelledby={`step-${no}-ask`}>
      <span className="path-no" aria-hidden="true">
        {no}
      </span>
      <h3 id={`step-${no}-ask`}>{s.ask}</h3>
      <p className="path-when">
        {pathWhen(s, new Date().getFullYear())}
        {here && "・いまここ"}
      </p>
      {s.story.map((p, i) => (
        <p key={i}>
          <T>{p}</T>
        </p>
      ))}
      {s.ideas.length > 0 && (
        <>
          <p className="path-label">考えた案</p>
          <Ideas ideas={s.ideas} />
        </>
      )}
      {s.decided && (
        <div className="path-decided">
          <b>決めた事</b>
          <p>
            <T>{s.decided}</T>
          </p>
        </div>
      )}
      {last && path.ahead.length > 0 && (
        <>
          <p className="path-label">この先</p>
          <ul className="path-ahead">
            {path.ahead.map((a, i) => (
              <li key={i}>
                <small>{a.when}</small>
                <b>{a.what}</b>
                {a.detail && <T>{a.detail}</T>}
              </li>
            ))}
          </ul>
        </>
      )}
      <details className="path-more">
        <summary>{s.said.length > 0 ? "その時のあなたの言葉と、元のタスク" : "元のタスク"}</summary>
        {s.said.map((q, i) => (
          <blockquote key={i}>
            <span>
              {fmtDateTime(q.at)}・#{q.seq}
            </span>
            {q.text}
          </blockquote>
        ))}
        <ul className="path-tasks">
          {tasks.map((t) => (
            <li key={t.id}>
              <button type="button" className="map-leaf" onClick={() => openTask(t.id, undefined, tasks.map((x) => x.id))}>
                <span className={`map-tag ${t.tone}`}>{t.label}</span>
                <span className="map-leaf-title">
                  <span className="map-leaf-no">#{t.seq}</span> {t.title}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </details>
      {s.aside && (
        <details className="path-more">
          <summary>同じころの別の話: {s.aside.title}</summary>
          <p>
            <T>{s.aside.story}</T>
          </p>
          <Ideas ideas={s.aside.ideas} />
        </details>
      )}
      <button type="button" className="link-btn path-ask" disabled={asked !== "no"} onClick={() => void ask()}>
        {asked === "sent" ? "書き直しを頼みました" : asked === "sending" ? "頼んでいます…" : "この話が分からない(AI に書き直しを頼む)"}
      </button>
      {!last && s.next && (
        <p className="path-next">
          <span>だから、次は</span>
          <T>{s.next}</T>
        </p>
      )}
    </section>
  );
}

/** いま読んでいる段。画面の上から3分の1を過ぎた、最後の段 */
function useReading(count: number): number {
  const [now, setNow] = useState(1);
  useEffect(() => {
    if (count === 0) return;
    let wait = 0;
    const mark = () => {
      wait = 0;
      let n = 1;
      for (let i = 1; i <= count; i++) if ((document.getElementById(`step-${i}`)?.getBoundingClientRect().top ?? Infinity) < innerHeight * 0.35) n = i;
      // 終わりまで読んだら、短い最後の段でも、最後を指す
      if (scrollY > 0 && innerHeight + scrollY >= document.documentElement.scrollHeight - 2) n = count;
      setNow(n);
    };
    const later = () => {
      wait ||= requestAnimationFrame(mark);
    };
    mark();
    addEventListener("scroll", later, { passive: true });
    addEventListener("resize", later);
    return () => {
      cancelAnimationFrame(wait);
      removeEventListener("scroll", later);
      removeEventListener("resize", later);
    };
  }, [count]);
  return now;
}

export default function PathPage({ id }: { id: string }) {
  const [path, setPath] = useState<PathView | null>(null);
  const [failed, setFailed] = useState<"" | "none" | "net">("");
  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/paths/${encodeURIComponent(id)}`);
      if (res.status === 404) return setFailed("none");
      if (!res.ok) throw new Error(String(res.status));
      setPath(((await res.json()) as { path: PathView }).path);
      setFailed("");
    } catch {
      setFailed("net");
    }
  }, [id]);
  useEffect(() => {
    void load();
    window.addEventListener(REFRESH_EVENT, load);
    return () => window.removeEventListener(REFRESH_EVENT, load);
  }, [load]);
  // 段を指すリンクで開いた時は、中身が届いてから動く(開いた時には、まだ段が無い)
  const went = useRef(false);
  useEffect(() => {
    if (!path || went.current) return;
    went.current = true;
    if (/^#step-\d+$/.test(location.hash)) document.getElementById(location.hash.slice(1))?.scrollIntoView();
  }, [path]);
  const now = useReading(path?.steps.length ?? 0);

  if (!path)
    return (
      <div className="path-page">
        <Link href="/themes" className="link-btn">
          ← 頭の地図へ
        </Link>
        <p className="theme-empty">{failed === "none" ? "この道筋はありません" : failed ? "読み込めませんでした。接続を確かめてください" : "読み込み中…"}</p>
      </div>
    );
  const used = [...new Set(path.steps.flatMap((s) => s.ideas.map((i) => i.fate)))];
  return (
    <article className="path-page">
      <header className="path-head">
        <Link href="/themes" className="link-btn">
          ← 頭の地図へ
        </Link>
        <h2>{path.title}</h2>
        <p>
          <span className="path-goal">目的</span>
          <T>{path.purpose}</T>
        </p>
        <p className="path-when">AI が書いた話です。最後に直した日時: {fmtDateTime(path.updatedAt)}</p>
        {path.waiting > 0 && (
          <p className="path-waiting" role="status">
            この後に、あなたの答えが{path.waiting}件あります。担当の AI が、次に動く時に書き足します。
          </p>
        )}
      </header>
      <div className="path-cols">
        <nav className="path-map" aria-label="30秒で読む">
          <h3>30秒で読む(押すと、その話へ)</h3>
          <ol>
            {path.steps.map((s, i) => (
              <li key={i}>
                <a href={`#step-${i + 1}`} aria-current={now === i + 1 ? "step" : undefined}>
                  <span className="path-no">{i + 1}</span>
                  <span>
                    <b>
                      {i === path.steps.length - 1 && path.open && "いまここ: "}
                      {s.line}
                    </b>
                    {twigs(s).map((t, k) => (
                      <span key={k} className={`path-twig ${t.fate}`}>
                        <Mark fate={t.fate} label />
                        <span>{t.name}</span>
                      </span>
                    ))}
                  </span>
                </a>
              </li>
            ))}
          </ol>
        </nav>
        <div className="path-story">
          {path.steps.length > 1 && (
            <nav className="path-bar" aria-label="今読んでいる所">
              {path.steps.map((s, i) => (
                <a key={i} href={`#step-${i + 1}`} className={i < now ? "done" : undefined} aria-label={`${i + 1} ${s.line}`} aria-current={now === i + 1 ? "step" : undefined}>
                  <i>{i + 1}</i>
                </a>
              ))}
            </nav>
          )}
          {used.length > 0 && (
            <p className="path-key">
              {used.map((f) => (
                <span key={f}>
                  <Mark fate={f} />
                  {FATE_LABELS[f]}
                </span>
              ))}
            </p>
          )}
          {path.steps.map((s, i) => (
            <Step key={i} s={s} no={i + 1} path={path} last={i === path.steps.length - 1} />
          ))}
        </div>
      </div>
      <footer className="path-foot">
        <p>「{NO_WHY.replace("。", "")}」は、記録に無かった所です。AI が作って埋めてはいません。</p>
      </footer>
    </article>
  );
}

/** 道筋を開くリンク(頭の地図・タスクの詳細)。onGo は、タスクの窓を先に閉じる時に渡す */
export function PathLinks({ paths, onGo }: { paths: readonly PathLink[]; onGo?: (href: string) => void }) {
  if (paths.length === 0) return null;
  return (
    <ul className="path-links">
      {paths.map((p) => (
        <li key={p.id}>
          <Link
            href={pathHref(p)}
            onClick={(e) => {
              if (!onGo || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
              e.preventDefault();
              onGo(pathHref(p));
            }}
          >
            <span className="path-links-label">
              ここまでの道筋を読む({p.no ? `話の区切り${p.steps}個のうち${p.no}番目` : `話の区切り${p.steps}個`})
            </span>
            <span>{p.title}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
