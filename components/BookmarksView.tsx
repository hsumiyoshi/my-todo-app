"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import AttentionBell from "./AttentionBell";
import ExternalLink from "./ExternalLink";
import { REFRESH_EVENT } from "./QuickAdd";
import { dayLabel, FRESH_DAYS, groupByShelf, isFresh, isStateStale, stateDay } from "./bookmarkShelves";
import { fmtShort, todayLocal, ymd } from "./dates";
import { openTask } from "./taskActions";
import { actorInfo } from "./types";
import { type Bookmark, type BookmarkPhase, hostOf, LIMITS, MENU_MAX, PHASES, STATE_STALE_DAYS } from "@/lib/bookmarks/model";

/**
 * ブックマーク(#518): 資料のリンクを並べ、いつでも開ける画面。
 * AIが作った資料(図鑑など)は、AIが MCP の bookmark_add で足す。人間はここで開き、足し・直し・消す。
 * #891: AI が作ったページの入口にした。人間は「ポータル・ダッシュボード的な各Artifactを俯瞰できる入口」を望み、
 * 1行ずつのリストでは物足りなかった。棚ごとにカードで並べ、何のページか・いつ開くか・いまの状態・最後に直した日を出す。
 * 役目を終えたページは「しまう」で下に畳む
 */

/** 件数がこれを超えたら、絞る欄を出す */
const FILTER_FROM = 6;
/** 棚の無い物の見出し(棚がほかに有る時だけ出す) */
const NO_SHELF = "そのほか";

interface Draft {
  title: string;
  url: string;
  note: string;
  openWhen: string;
  shelf: string;
  state: string;
  phase: BookmarkPhase;
  pageUpdatedOn: string;
  task: string;
  entrance: boolean;
  menu: string;
}

const draftOf = (b?: Bookmark): Draft => ({
  title: b?.title ?? "",
  url: b?.url ?? "",
  note: b?.note ?? "",
  openWhen: b?.openWhen ?? "",
  shelf: b?.shelf ?? "",
  state: b?.state ?? "",
  phase: b?.phase ?? "live",
  pageUpdatedOn: b?.pageUpdatedOn ?? "",
  task: b?.task?.seq ? String(b.task.seq) : "",
  entrance: b?.entrance ?? false,
  menu: b?.menu ?? "",
});

async function send(url: string, method: string, body?: unknown): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => null);
  const data = ((await res?.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  return { ok: !!res?.ok, data };
}

/** 足す欄と、1件を直す欄で使う。URL を先に置く(貼ってから題名を書く順にする)。full で、AI がふだん書く欄も出す */
function BookmarkForm({
  initial,
  full,
  shelves,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial: Draft;
  full: boolean;
  shelves: string[];
  submitLabel: string;
  onSubmit: (d: Draft) => Promise<string | null>;
  onCancel: () => void;
}) {
  const [d, setD] = useState(initial);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    const err = await onSubmit(d);
    setBusy(false);
    setError(err ?? "");
  };
  const field = (key: Exclude<keyof Draft, "entrance">, label: string, max: number, placeholder: string) => (
    <label className="bm-field">
      <span>{label}</span>
      <input value={d[key]} onChange={(e) => setD({ ...d, [key]: e.target.value })} placeholder={placeholder} maxLength={max} list={key === "shelf" ? "bm-shelf-names" : undefined} />
    </label>
  );
  return (
    <form
      className="bm-form"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") onCancel();
      }}
    >
      <label className="bm-field">
        <span>URL</span>
        <input type="url" inputMode="url" value={d.url} onChange={(e) => setD({ ...d, url: e.target.value })} placeholder="https://" maxLength={LIMITS.url} required />
      </label>
      {field("title", "題名(空なら URL の場所)", LIMITS.title, "例: 構成の図鑑")}
      {field("note", "何のページか", LIMITS.note, "例: 事業の型と、その事例の一覧")}
      {field("openWhen", "いつ開くか", LIMITS.openWhen, "例: 提案の前に見返す")}
      {field("shelf", "棚(同じ棚の物を並べる見出し)", LIMITS.shelf, "例: ロボット")}
      <datalist id="bm-shelf-names">
        {shelves.map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>
      {full && (
        <>
          {field("state", "いまの状態", LIMITS.state, "例: 見学の記録を 11/28 から足す")}
          <div className="bm-field-row">
            <label className="bm-field">
              <span>状態</span>
              <select value={d.phase} onChange={(e) => setD({ ...d, phase: e.target.value as BookmarkPhase })}>
                {Object.entries(PHASES).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </select>
            </label>
            <label className="bm-field">
              <span>最後に直した日</span>
              <input type="date" value={d.pageUpdatedOn} onChange={(e) => setD({ ...d, pageUpdatedOn: e.target.value })} />
            </label>
            <label className="bm-field">
              <span>関係するタスクの番号</span>
              <input inputMode="numeric" value={d.task} onChange={(e) => setD({ ...d, task: e.target.value })} placeholder="例: 880" maxLength={10} />
            </label>
          </div>
          {/* 棚の入口(#1018)。棚の今と、どれを開くかを書いたカードを、棚の先頭に置く */}
          <label className="bm-check">
            <input type="checkbox" checked={d.entrance} onChange={(e) => setD({ ...d, entrance: e.target.checked })} />
            棚の入口にする(棚の先頭に置く)
          </label>
          {field("menu", `アプリのメニューに出す名前(空なら出さない。${MENU_MAX}つまで)`, LIMITS.menu, "例: マインドマップ")}
        </>
      )}
      {error && (
        <p className="bm-error" role="alert">
          {error}
        </p>
      )}
      <div className="bm-form-actions">
        <button type="submit" className="btn primary" disabled={busy}>
          {submitLabel}
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          やめる
        </button>
      </div>
    </form>
  );
}

/** メニューの行(#1936)を、次の定期の取り直しを待たずに直す */
const refreshMenu = () => window.dispatchEvent(new CustomEvent(REFRESH_EVENT));

/** 1枚のカード。題名の線がカード全体に広がり、どこを押しても開く(下の小さなボタンを除く) */
function Tile({ b, today, onEdit, onPhase, onRemove }: { b: Bookmark; today: string; onEdit: () => void; onPhase: (p: BookmarkPhase) => void; onRemove: () => void }) {
  const fresh = isFresh(b, today);
  const stateOn = stateDay(b);
  const stale = isStateStale(b, today);
  return (
    <li className={`bm-tile${b.phase === "wip" ? " wip" : ""}${b.entrance ? " entrance" : ""}`}>
      <div className="bm-tile-top">
        {b.entrance && (
          <span className="bm-tag entrance" title="この棚の入口。棚の今と、どれを開くかを書いたカード">
            入口
          </span>
        )}
        <span className="bm-host">{hostOf(b.url)}</span>
        {b.menu && (
          <span className="bm-tag menu" title={`アプリのメニューに「${b.menu}」の名前で出ています。「直す」で変えられます`}>
            メニュー
          </span>
        )}
        {b.phase === "wip" && <span className="bm-tag wip">{PHASES.wip}</span>}
        {fresh && (
          <span className="bm-tag fresh" title={`この${FRESH_DAYS}日のうちに直したページ`}>
            新しい
          </span>
        )}
      </div>
      <ExternalLink href={b.url} className="bm-title">
        {b.title}
      </ExternalLink>
      {b.note && <p className="bm-note">{b.note}</p>}
      {b.openWhen && (
        <p className="bm-when">
          <span className="bm-label">いつ開く</span>
          {b.openWhen}
        </p>
      )}
      {b.state && (
        <p className={`bm-state${stale ? " stale" : ""}`}>
          <span className="bm-label">いま</span>
          {b.state}
          {/* 状態を書いた日(#1018)。ページを直した日とは別。古い時は印を付ける */}
          {stateOn && (
            <span className="bm-state-on">
              {dayLabel(stateOn, today)}に書いた
              {stale && (
                <span className="bm-tag stale" title={`${STATE_STALE_DAYS}日より長く書き直していない状態です。今と違うかもしれません`}>
                  古い
                </span>
              )}
            </span>
          )}
        </p>
      )}
      <div className="bm-foot">
        <span className="bm-made">
          {b.pageUpdatedOn ? `${dayLabel(b.pageUpdatedOn, today)}に直した` : `${dayLabel(ymd(new Date(b.createdAt)), today)}に足した`}・{actorInfo(b.createdBy).label}
        </span>
        {b.task && (
          <button type="button" className="bm-task" onClick={() => openTask(b.task!.id)} title={`#${b.task.seq} ${b.task.title} を開く`}>
            #{b.task.seq} {b.task.title}
          </button>
        )}
        <span className="bm-actions">
          <button type="button" className="link-btn" onClick={onEdit}>
            直す
          </button>
          <button type="button" className="link-btn" onClick={() => onPhase("shelved")}>
            しまう
          </button>
          <button type="button" className="link-btn danger" onClick={onRemove}>
            消す
          </button>
        </span>
      </div>
    </li>
  );
}

export default function BookmarksView() {
  const [items, setItems] = useState<Bookmark[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const [notice, setNotice] = useState("");
  const today = todayLocal();

  const load = useCallback(async () => {
    const res = await fetch("/api/bookmarks").catch(() => null);
    const data = res?.ok ? ((await res.json().catch(() => null)) as { bookmarks?: Bookmark[] } | null) : null;
    if (!data?.bookmarks) return setFailed(true);
    setFailed(false);
    setItems(data.bookmarks);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!items || !q) return items;
    return items.filter((b) => [b.title, b.note, b.openWhen, b.state, b.shelf, b.url, b.task?.title].join(" ").toLowerCase().includes(q));
  }, [items, query]);
  const open = useMemo(() => (shown ?? []).filter((b) => b.phase !== "shelved"), [shown]);
  const shelved = useMemo(() => (shown ?? []).filter((b) => b.phase === "shelved"), [shown]);
  const groups = useMemo(() => groupByShelf(open), [open]);
  const shelfNames = useMemo(() => [...new Set((items ?? []).map((b) => b.shelf).filter((s): s is string => !!s))], [items]);
  const counts = useMemo(() => {
    const all = items ?? [];
    return {
      live: all.filter((b) => b.phase === "live").length,
      wip: all.filter((b) => b.phase === "wip").length,
      shelved: all.filter((b) => b.phase === "shelved").length,
      fresh: all.filter((b) => b.phase !== "shelved" && isFresh(b, today)).length,
      stale: all.filter((b) => b.phase !== "shelved" && isStateStale(b, today)).length,
    };
  }, [items, today]);

  const body = (d: Draft, full: boolean) => ({
    title: d.title,
    url: d.url,
    note: d.note,
    openWhen: d.openWhen,
    shelf: d.shelf,
    ...(full ? { state: d.state, phase: d.phase, pageUpdatedOn: d.pageUpdatedOn, task: d.task.trim(), entrance: d.entrance, menu: d.menu } : {}),
  });
  const add = async (d: Draft): Promise<string | null> => {
    const { ok, data } = await send("/api/bookmarks", "POST", body(d, false));
    if (!ok) return String(data.error ?? "足せませんでした。電波を確かめてください");
    const b = data.bookmark as Bookmark;
    setAdding(false);
    setNotice(`「${b.title}」を足しました`);
    await load();
    return null;
  };
  const patch = async (b: Bookmark, d: Draft): Promise<string | null> => {
    // いまの状態は、書き換えた時だけ送る。送ると状態を書いた日が進むので、題名だけ直しても「今日書いた」になった(#1018)
    const { state, ...rest } = body(d, true);
    const { ok, data } = await send(`/api/bookmarks/${b.id}`, "PATCH", d.state.trim() === (b.state ?? "") ? rest : { ...rest, state });
    if (!ok) return String(data.error ?? "直せませんでした。電波を確かめてください");
    setEditing(null);
    if (d.menu.trim() !== (b.menu ?? "") || b.menu) refreshMenu();
    await load();
    return null;
  };
  const setPhase = async (b: Bookmark, phase: BookmarkPhase) => {
    const { ok, data } = await send(`/api/bookmarks/${b.id}`, "PATCH", { phase });
    setNotice(ok ? (phase === "shelved" ? `「${b.title}」をしまいました(下の「しまったページ」から出せます)` : `「${b.title}」を出しました`) : String(data.error ?? "直せませんでした。電波を確かめてください"));
    if (b.menu) refreshMenu();
    await load();
  };
  const remove = async (b: Bookmark) => {
    if (!window.confirm(`「${b.title}」をブックマークから消しますか(リンク先の資料は消えません)`)) return;
    const { ok } = await send(`/api/bookmarks/${b.id}`, "DELETE");
    setNotice(ok ? `「${b.title}」を消しました` : "消せませんでした。電波を確かめてください");
    if (b.menu) refreshMenu();
    await load();
  };
  const editForm = (b: Bookmark) => (
    <BookmarkForm initial={draftOf(b)} full shelves={shelfNames} submitLabel="直す" onSubmit={(d) => patch(b, d)} onCancel={() => setEditing(null)} />
  );
  const tiles = (list: Bookmark[]) => (
    <ul className="bm-grid">
      {list.map((b) =>
        editing === b.id ? (
          <li key={b.id} className="bm-tile editing">
            {editForm(b)}
          </li>
        ) : (
          <Tile key={b.id} b={b} today={today} onEdit={() => setEditing(b.id)} onPhase={(p) => void setPhase(b, p)} onRemove={() => void remove(b)} />
        )
      )}
    </ul>
  );
  const named = groups.length > 1 || (groups.length === 1 && groups[0].shelf !== null);
  const shelfId = (s: string | null) => `bm-shelf-${s === null ? "none" : encodeURIComponent(s).replace(/%/g, "")}`;

  return (
    <>
      <div className="page-header">
        <h1 className="view-title">ブックマーク</h1>
        <div className="header-tools">
          <AttentionBell />
        </div>
      </div>
      <div className="bm-wrap">
        <p className="bm-lead">AI が作ったページと、資料のリンクの入口です。カードを押すと開きます。</p>
        {items && items.length > 0 && (
          <p className="bm-summary" aria-label="ページの数">
            <span>
              {PHASES.live} <b>{counts.live}</b>
            </span>
            {counts.wip > 0 && (
              <span>
                {PHASES.wip} <b>{counts.wip}</b>
              </span>
            )}
            {counts.fresh > 0 && (
              <span>
                この{FRESH_DAYS}日で直した <b>{counts.fresh}</b>
              </span>
            )}
            {counts.stale > 0 && (
              <span title={`いまの状態を${STATE_STALE_DAYS}日より長く書き直していないカード`}>
                状態が古い <b>{counts.stale}</b>
              </span>
            )}
            {counts.shelved > 0 && (
              <span>
                {PHASES.shelved} <b>{counts.shelved}</b>
              </span>
            )}
          </p>
        )}
        <div className="bm-tools">
          {!adding && (
            <button type="button" className="btn primary" onClick={() => (setAdding(true), setNotice(""))}>
              リンクを足す
            </button>
          )}
          {items && items.length > FILTER_FROM && (
            <input
              className="bm-search"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="題名・説明・状態で絞る"
              aria-label="題名・説明・状態で絞る"
            />
          )}
        </div>
        {named && groups.length > 1 && (
          <nav className="bm-shelves" aria-label="棚">
            {groups.map((g) => (
              <a key={g.shelf ?? ""} href={`#${shelfId(g.shelf)}`} className="bm-shelf-chip">
                {g.shelf ?? NO_SHELF} <span>{g.items.length}</span>
              </a>
            ))}
          </nav>
        )}
        {adding && (
          <section className="bm-card" aria-label="リンクを足す">
            <BookmarkForm initial={draftOf()} full={false} shelves={shelfNames} submitLabel="足す" onSubmit={add} onCancel={() => setAdding(false)} />
          </section>
        )}
        {notice && (
          <p className="bm-notice" role="status">
            {notice}
          </p>
        )}

        {failed ? (
          <div className="empty">読み込めませんでした。電波を確かめてください</div>
        ) : shown === null ? (
          <div className="empty">読み込み中…</div>
        ) : items?.length === 0 ? (
          <div className="empty">まだリンクがありません。「リンクを足す」で貼るか、AIに「ブックマークに足して」と頼んでください</div>
        ) : shown.length === 0 ? (
          <div className="empty">「{query.trim()}」を含むリンクはありません</div>
        ) : (
          <>
            {groups.map((g) =>
              named ? (
                <section key={g.shelf ?? ""} className="bm-shelf" id={shelfId(g.shelf)} aria-label={g.shelf ?? NO_SHELF}>
                  <h2 className="bm-shelf-title">
                    {g.shelf ?? NO_SHELF} <span>{g.items.length}</span>
                  </h2>
                  {tiles(g.items)}
                </section>
              ) : (
                <div key="all">{tiles(g.items)}</div>
              )
            )}
            {shelved.length > 0 && (
              <details className="bm-shelved" open={query.trim() !== "" || shelved.some((b) => b.id === editing)}>
                <summary>
                  しまったページ {shelved.length}件
                </summary>
                <ul className="bm-list">
                  {shelved.map((b) =>
                    editing === b.id ? (
                      <li key={b.id} className="bm-item editing">
                        {editForm(b)}
                      </li>
                    ) : (
                      <li key={b.id} className="bm-item">
                        <ExternalLink href={b.url} className="bm-title">
                          {b.title}
                        </ExternalLink>
                        {b.note && <div className="bm-note">{b.note}</div>}
                        <div className="bm-meta">
                          <span className="bm-host">{hostOf(b.url)}</span>
                          <span>
                            {actorInfo(b.createdBy).label}が {fmtShort(ymd(new Date(b.createdAt)))} に足した
                          </span>
                          <span className="bm-actions">
                            <button type="button" className="link-btn" onClick={() => void setPhase(b, "live")}>
                              出す
                            </button>
                            <button type="button" className="link-btn" onClick={() => setEditing(b.id)}>
                              直す
                            </button>
                            <button type="button" className="link-btn danger" onClick={() => void remove(b)}>
                              消す
                            </button>
                          </span>
                        </div>
                      </li>
                    )
                  )}
                </ul>
              </details>
            )}
          </>
        )}
      </div>
    </>
  );
}
