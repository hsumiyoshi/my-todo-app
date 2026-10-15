"use client";

import { useEffect, useState } from "react";
import AttentionBell from "./AttentionBell";
import { applyPattern, reloadReference, useReference, type RefItem } from "./ReferenceHint";
import ExternalLink from "./ExternalLink";
import { showToast } from "./taskActions";

/** 型の編集欄の中身。id が無ければ新しく足す */
interface Draft {
  id?: number;
  scene: number;
  pattern: string;
  note: string;
  source: string;
  url: string;
}

async function send(url: string, method: string, body: unknown): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
  const data = ((await res?.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  return { ok: !!res?.ok, data };
}

/** 型を直す・足す欄。保存で閉じる */
function ItemForm({ draft, onDone }: { draft: Draft; onDone: () => void }) {
  const [d, setD] = useState(draft);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    const body = { pattern: d.pattern, note: d.note, source: d.source, url: d.url };
    const r = d.id ? await send(`/api/reference/items/${d.id}`, "PATCH", body) : await send("/api/reference/items", "POST", { scene: d.scene, ...body });
    setBusy(false);
    if (!r.ok) {
      setError(typeof r.data.error === "string" ? r.data.error : "保存できませんでした");
      return;
    }
    showToast({ text: d.id ? `型を直しました: ${d.pattern}` : `型を足しました: ${d.pattern}` });
    reloadReference();
    onDone();
  };
  const field = (key: "pattern" | "source" | "url", label: string, placeholder?: string) => (
    <label className="ref-form-field">
      <span>{label}</span>
      <input value={d[key]} placeholder={placeholder} onChange={(e) => setD({ ...d, [key]: e.target.value })} />
    </label>
  );
  return (
    <div
      className="ref-form"
      onKeyDown={(e) => {
        if (e.key === "Escape") onDone();
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void save();
      }}
    >
      {field("pattern", "型(1行)")}
      <label className="ref-form-field">
        <span>一言</span>
        <textarea rows={2} value={d.note} onChange={(e) => setD({ ...d, note: e.target.value })} />
      </label>
      {field("source", "出典(任意)")}
      {field("url", "出典のURL(任意)", "https://")}
      {error && <p className="ref-form-error">{error}</p>}
      <div className="ref-form-actions">
        <button type="button" className="btn small" onClick={onDone}>
          やめる
        </button>
        <button type="button" className="btn small primary" disabled={busy || !d.pattern.trim() || !d.note.trim()} onClick={() => void save()}>
          {d.id ? "保存する" : "足す"}
        </button>
      </div>
    </div>
  );
}

/**
 * 逆引きリファレンスのページ。場面の目次から飛び、仕事で型を使ったら「使った」で記録する。
 * 文字で絞ると、型・一言・出典のどれかに含む物だけを出す(パレットからもここへ来る)。
 * 「編集」で、型を足す・直す・選んで消す(#225)。消した直後は取り消せる
 */
export default function ReferenceView() {
  const scenes = useReference();
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<Draft | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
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
  const shownIds = shown.flatMap((sc) => sc.items.map((i) => i.id));

  const toggle = (id: number) => {
    const next = new Set(picked);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setPicked(next);
  };
  /** 型を消す。1件はすぐ消し(取り消せる)、まとめて消す時だけ確かめる */
  const removeIds = async (ids: number[], label: string) => {
    if (!ids.length) return;
    if (ids.length > 1 && !window.confirm(`選んだ ${ids.length} 件の型を消しますか? 消した直後なら取り消せます`)) return;
    const r = await send("/api/reference/items/delete", "POST", { ids });
    if (!r.ok) {
      showToast({ text: typeof r.data.error === "string" ? r.data.error : "消せませんでした", tone: "error" });
      return;
    }
    setPicked((prev) => new Set([...prev].filter((id) => !ids.includes(id))));
    reloadReference();
    const rows = r.data.deleted;
    showToast({
      id: "ref-delete",
      text: label,
      action: {
        label: "取り消す",
        run: () =>
          void send("/api/reference/items/restore", "POST", { rows }).then((u) => {
            showToast({ id: "ref-delete", text: u.ok ? "消した型を戻しました" : "戻せませんでした", tone: u.ok ? "info" : "error" });
            reloadReference();
          }),
      },
    });
  };
  const draftOf = (scene: number, it?: RefItem): Draft => ({
    id: it?.id,
    scene,
    pattern: it?.pattern ?? "",
    note: it?.note ?? "",
    source: it?.source ?? "",
    url: it?.url ?? "",
  });

  return (
    <>
      <div className="page-header">
        <h1 className="view-title">リファレンス</h1>
        <div className="header-tools">
          {scenes && scenes.length > 0 && (
            <button
              type="button"
              className={`btn small ${editing ? "primary" : ""}`}
              aria-pressed={editing}
              onClick={() => {
                setEditing(!editing);
                setForm(null);
                setPicked(new Set());
              }}
            >
              {editing ? "編集を終える" : "編集(足す・直す・消す)"}
            </button>
          )}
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
            {editing
              ? "各型の「直す」「消す」で1件ずつ、チェックで選べばまとめて消せる。消した直後は、下に出る「取り消す」で戻る。"
              : `仕事の節目に型を読み、実際に使ったら「使った」を押す。回数が残り、まだ使っていない型が分かる。まだ使っていない型は ${unused}/${total} 件。`}
          </p>
          <input
            className="ref-search"
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="やりたいこと・言葉・出典で引く(例: 決める・提案・観察記録)"
            aria-label="リファレンスを引く"
          />
          {editing && (
            <div className="ref-edit-bar">
              <button
                type="button"
                className="btn small"
                disabled={!shownIds.length}
                onClick={() => setPicked(shownIds.every((id) => picked.has(id)) ? new Set() : new Set(shownIds))}
              >
                {shownIds.length && shownIds.every((id) => picked.has(id)) ? "選ぶのをやめる" : needle ? `絞った ${shownIds.length} 件を選ぶ` : "すべて選ぶ"}
              </button>
              <button type="button" className="btn small danger" disabled={!picked.size} onClick={() => void removeIds([...picked], `型を ${picked.size} 件消しました`)}>
                選んだ {picked.size} 件を消す
              </button>
            </div>
          )}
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
                {sc.items.map((it) =>
                  form?.id === it.id ? (
                    <li key={it.id} className="ref-item">
                      <ItemForm draft={form} onDone={() => setForm(null)} />
                    </li>
                  ) : (
                    <li key={it.id} className={`ref-item ${picked.has(it.id) ? "picked" : ""}`}>
                      {editing && (
                        <input
                          type="checkbox"
                          className="ref-pick"
                          checked={picked.has(it.id)}
                          onChange={() => toggle(it.id)}
                          aria-label={`「${it.pattern}」を選ぶ`}
                        />
                      )}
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
                          <span className={`ref-uses ${it.uses === 0 ? "zero" : ""}`}>使った {it.uses}回</span>
                        </div>
                      </div>
                      {editing ? (
                        <div className="ref-item-actions">
                          <button type="button" className="btn small" onClick={() => setForm(draftOf(sc.no, it))}>
                            直す
                          </button>
                          <button
                            type="button"
                            className="btn small danger"
                            aria-label={`「${it.pattern}」を消す`}
                            onClick={() => void removeIds([it.id], `型を消しました: ${it.pattern}`)}
                          >
                            消す
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="btn small"
                          title="仕事でこの型を使ったら押す。回数が1つ増える"
                          onClick={() => void applyPattern(sc.no, it.pattern)}
                        >
                          使った
                        </button>
                      )}
                    </li>
                  )
                )}
                {editing &&
                  !needle &&
                  (form && !form.id && form.scene === sc.no ? (
                    <li className="ref-item">
                      <ItemForm draft={form} onDone={() => setForm(null)} />
                    </li>
                  ) : (
                    <li className="ref-item ref-add">
                      <button type="button" className="btn small" onClick={() => setForm(draftOf(sc.no))}>
                        ＋ 型を足す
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
