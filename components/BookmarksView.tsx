"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import AttentionBell from "./AttentionBell";
import ExternalLink from "./ExternalLink";
import { fmtShort, ymd } from "./dates";
import { actorInfo } from "./types";
import { type Bookmark, hostOf, LIMITS } from "@/lib/bookmarks/model";

/**
 * ブックマーク(#518): 資料のリンクを並べ、いつでも開ける画面。
 * AIが作った資料(図鑑など)は、AIが MCP の bookmark_add で足す。人間はここで開き、足し・直し・消す
 */

/** 件数がこれを超えたら、絞る欄を出す */
const FILTER_FROM = 6;

interface Draft {
  title: string;
  url: string;
  note: string;
}

async function send(url: string, method: string, body?: unknown): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => null);
  const data = ((await res?.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  return { ok: !!res?.ok, data };
}

/** 足す欄と、1件を直す欄で使う。URL を先に置く(貼ってから題名を書く順にする) */
function BookmarkForm({
  initial,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial: Draft;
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
      <label className="bm-field">
        <span>題名(空なら URL の場所)</span>
        <input value={d.title} onChange={(e) => setD({ ...d, title: e.target.value })} placeholder="例: 構成の図鑑" maxLength={LIMITS.title} />
      </label>
      <label className="bm-field">
        <span>一言の説明</span>
        <input value={d.note} onChange={(e) => setD({ ...d, note: e.target.value })} placeholder="例: 提案の前に見返す" maxLength={LIMITS.note} />
      </label>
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

export default function BookmarksView() {
  const [items, setItems] = useState<Bookmark[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const [notice, setNotice] = useState("");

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
    return items.filter((b) => `${b.title} ${b.note ?? ""} ${b.url}`.toLowerCase().includes(q));
  }, [items, query]);

  const add = async (d: Draft): Promise<string | null> => {
    const { ok, data } = await send("/api/bookmarks", "POST", d);
    if (!ok) return String(data.error ?? "足せませんでした。電波を確かめてください");
    const b = data.bookmark as Bookmark;
    setAdding(false);
    setNotice(`「${b.title}」を足しました`);
    await load();
    return null;
  };
  const patch = async (id: number, d: Draft): Promise<string | null> => {
    const { ok, data } = await send(`/api/bookmarks/${id}`, "PATCH", d);
    if (!ok) return String(data.error ?? "直せませんでした。電波を確かめてください");
    setEditing(null);
    await load();
    return null;
  };
  const remove = async (b: Bookmark) => {
    if (!window.confirm(`「${b.title}」をブックマークから消しますか(リンク先の資料は消えません)`)) return;
    const { ok } = await send(`/api/bookmarks/${b.id}`, "DELETE");
    setNotice(ok ? `「${b.title}」を消しました` : "消せませんでした。電波を確かめてください");
    await load();
  };

  return (
    <>
      <div className="page-header">
        <h1 className="view-title">ブックマーク</h1>
        <div className="header-tools">
          <AttentionBell />
        </div>
      </div>
      <div className="bm-wrap">
        <p className="bm-lead">資料のリンクを置く場所です。AIが作った資料は、AIがここに足します。</p>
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
              placeholder="題名・説明で絞る"
              aria-label="題名・説明で絞る"
            />
          )}
        </div>
        {adding && (
          <section className="bm-card" aria-label="リンクを足す">
            <BookmarkForm initial={{ title: "", url: "", note: "" }} submitLabel="足す" onSubmit={add} onCancel={() => setAdding(false)} />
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
          <ul className="bm-list">
            {shown.map((b) =>
              editing === b.id ? (
                <li key={b.id} className="bm-item editing">
                  <BookmarkForm initial={{ title: b.title, url: b.url, note: b.note ?? "" }} submitLabel="直す" onSubmit={(d) => patch(b.id, d)} onCancel={() => setEditing(null)} />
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
        )}
      </div>
    </>
  );
}
