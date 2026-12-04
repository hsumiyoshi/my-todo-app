"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import AttentionBell from "./AttentionBell";
import { openTask } from "./taskActions";
import { dayWithDow, gapItems, sinceLabel, soonItems, untilLabel } from "./itemLabels";
import { RelationBadge, RelationSelect } from "./ItemRelation";
import {
  CATEGORIES,
  categoryOrder,
  intervalLabel,
  isTentative,
  KINDS,
  LIMITS,
  relationOf,
  STATES,
  type ItemView,
} from "@/lib/items/model";

/**
 * もの・こと・人(#893): 暮らしで気にかけ続ける物の一覧。
 * 上に「日付が近い物」と「間が空いている物」を出し、週の見直しの選択(動かす・寝かせる・外す・準備する・今回は何もしない)をその場で選ぶ。
 * 下に分類ごとの項目を並べる。項目を押すと、計画とタスクの画面(/items/[id])が開く。
 * 広い画面では、2つの見直しの欄を横に並べ、分類の箱を2〜3列に並べる(人間が「余白が多い」と言った。#893 の差し戻し)
 */

/** 見直しの欄に、はじめに出す件数。残りは「ほか n件を見る」で出す(長い欄が画面の下まで続き、余白が多く見えた) */
const REVIEW_SHOWN = 6;

async function send(url: string, method: string, body?: unknown): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => null);
  const data = ((await res?.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  return { ok: !!res?.ok, data };
}

/** 項目の1行の下に出す短い様子: 次 12/01(火)・最後 12日前・2週ごと。間は、関わり方の印に出ている時は繰り返さない */
function ItemMeta({ it, today }: { it: ItemView; today: string }) {
  const intervalShown = relationOf(it)?.key === "interval";
  return (
    <span className="it-meta">
      {it.next && (
        <span className="it-next" title={`次 ${dayWithDow(it.next.date)} ${it.next.label}`}>
          次 {dayWithDow(it.next.date)} {it.next.label}
        </span>
      )}
      <span>最後 {sinceLabel(it.lastTouched, today)}</span>
      {it.intervalDays && !intervalShown && <span>{intervalLabel(it.intervalDays)}</span>}
      {it.openTasks > 0 && <span>タスク {it.openTasks}</span>}
    </span>
  );
}

function AddForm({ onDone, onCancel }: { onDone: (id: number) => void; onCancel: () => void }) {
  const [name, setName] = useState("");
  const [category, setCategory] = useState<string>(CATEGORIES[0]);
  const [kind, setKind] = useState("");
  const [relation, setRelation] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    const { ok, data } = await send("/api/items", "POST", { name, category, kind, relation: relation || null });
    setBusy(false);
    if (!ok) return setError(String(data.error ?? "足せませんでした。電波を確かめてください"));
    onDone((data.item as { id: number }).id);
  };
  return (
    <form
      className="it-add"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <label className="it-field">
        <span>名前</span>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="例: 英語" maxLength={LIMITS.name} required autoFocus />
      </label>
      <div className="it-field-row">
        <label className="it-field">
          <span>分類</span>
          <select value={category} onChange={(e) => setCategory(e.target.value)}>
            {CATEGORIES.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
        <label className="it-field">
          <span>型</span>
          <input value={kind} onChange={(e) => setKind(e.target.value)} list="it-kinds" placeholder="例: 学び" maxLength={LIMITS.kind} />
        </label>
      </div>
      <datalist id="it-kinds">
        {KINDS.map((k) => (
          <option key={k} value={k} />
        ))}
      </datalist>
      <RelationSelect value={relation} onChange={setRelation} />
      {error && (
        <p className="it-error" role="alert">
          {error}
        </p>
      )}
      <div className="it-actions">
        <button type="submit" className="btn primary" disabled={busy || !name.trim()}>
          足して開く
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          やめる
        </button>
      </div>
    </form>
  );
}

export default function ItemsView() {
  const router = useRouter();
  const [items, setItems] = useState<ItemView[] | null>(null);
  const [today, setToday] = useState("");
  const [failed, setFailed] = useState(false);
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState<number | null>(null);
  /** 見直しの欄を全部出すか(はじめは REVIEW_SHOWN 件まで) */
  const [allSoon, setAllSoon] = useState(false);
  const [allGaps, setAllGaps] = useState(false);

  const load = useCallback(async () => {
    const { ok, data } = await send("/api/items", "GET");
    if (!ok || !Array.isArray(data.items)) return setFailed(true);
    setFailed(false);
    setItems(data.items as ItemView[]);
    setToday(String(data.today));
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const review = async (it: ItemView, action: string, done: string) => {
    setBusy(it.id);
    const { ok, data } = await send(`/api/items/${it.id}/review`, "POST", { action });
    setBusy(null);
    if (!ok) return setNotice(String(data.error ?? "選べませんでした。電波を確かめてください"));
    const task = data.task as { seq: number | null; title: string } | null;
    setNotice(task ? `「${it.name}」: タスク #${task.seq} ${task.title} を起こしました` : `「${it.name}」を${done}`);
    await load();
  };

  const live = useMemo(() => (items ?? []).filter((i) => i.state !== "dropped"), [items]);
  const dropped = useMemo(() => (items ?? []).filter((i) => i.state === "dropped"), [items]);
  const soon = useMemo(() => soonItems(live), [live]);
  const gaps = useMemo(() => gapItems(live), [live]);
  const groups = useMemo(() => {
    const m = new Map<string | null, ItemView[]>();
    for (const it of live) m.set(it.category, [...(m.get(it.category) ?? []), it]);
    return [...m.entries()].sort((a, b) => categoryOrder(a[0], b[0]));
  }, [live]);

  return (
    <>
      <div className="page-header">
        <h1 className="view-title">もの・こと・人</h1>
        <div className="header-tools">
          <AttentionBell />
        </div>
      </div>
      <div className="it-wrap">
        <div className="it-tools">
          <p className="it-lead">暮らしで気にかけ続ける物の一覧です。項目を押すと、計画と結び付いたタスクが開きます。</p>
          {!adding && (
            <button type="button" className="btn primary" onClick={() => (setAdding(true), setNotice(""))}>
              項目を足す
            </button>
          )}
        </div>
        {adding && (
          <section className="it-card" aria-label="項目を足す">
            <AddForm onDone={(id) => router.push(`/items/${id}`)} onCancel={() => setAdding(false)} />
          </section>
        )}
        {notice && (
          <p className="it-notice" role="status">
            {notice}
          </p>
        )}

        {failed ? (
          <div className="empty">読み込めませんでした。電波を確かめてください</div>
        ) : items === null ? (
          <div className="empty">読み込み中…</div>
        ) : items.length === 0 ? (
          <div className="empty">まだ項目がありません。「項目を足す」で足すか、プライベートAI に「一覧を移して」と頼んでください</div>
        ) : (
          <>
            {(soon.length > 0 || gaps.length > 0) && (
              <div className="it-reviews">
                {soon.length > 0 && (
                  <section className="it-review soon" aria-label="日付が近い物">
                    <h2 className="it-h2">
                      日付が近い物 <span>{soon.length}</span>
                    </h2>
                    <ul className="it-review-list">
                      {(allSoon ? soon : soon.slice(0, REVIEW_SHOWN)).map((it) => (
                        <li key={it.id} className="it-review-row">
                          <div className="it-review-main">
                            <span className={`it-when${it.next!.date < today ? " late" : ""}`}>
                              {dayWithDow(it.next!.date)} <b>{untilLabel(it.next!.date, today)}</b>
                            </span>
                            <span className="it-row-head">
                              <Link href={`/items/${it.id}`} className="it-name">
                                {it.name}
                              </Link>
                              <RelationBadge it={it} />
                            </span>
                            <span className="it-sub">{it.next!.label}</span>
                          </div>
                          <div className="it-choices">
                            {it.next!.taskId ? (
                              <button type="button" className="btn small" onClick={() => openTask(it.next!.taskId!)}>
                                タスクを開く
                              </button>
                            ) : (
                              <>
                                <button type="button" className="btn small primary" disabled={busy === it.id} onClick={() => void review(it, "prepare", "")}>
                                  準備する
                                </button>
                                <button type="button" className="btn small" disabled={busy === it.id} onClick={() => void review(it, "skip", "今回は何もしない事にしました")}>
                                  今回は何もしない
                                </button>
                              </>
                            )}
                          </div>
                        </li>
                      ))}
                    </ul>
                    {!allSoon && soon.length > REVIEW_SHOWN && (
                      <button type="button" className="link-btn it-more" onClick={() => setAllSoon(true)}>
                        ほか {soon.length - REVIEW_SHOWN}件を見る
                      </button>
                    )}
                  </section>
                )}
                {gaps.length > 0 && (
                  <section className="it-review gap" aria-label="間が空いている物">
                    <h2 className="it-h2">
                      間が空いている物 <span>{gaps.length}</span>
                    </h2>
                    <ul className="it-review-list">
                      {(allGaps ? gaps : gaps.slice(0, REVIEW_SHOWN)).map((it) => (
                        <li key={it.id} className="it-review-row">
                          <div className="it-review-main">
                            <span className="it-row-head">
                              <Link href={`/items/${it.id}`} className="it-name">
                                {it.name}
                              </Link>
                              <RelationBadge it={it} />
                            </span>
                            <span className="it-sub">
                              {/* 間は、関わり方の印に出ている時は繰り返さない */}
                              最後 {sinceLabel(it.lastTouched, today)}・{relationOf(it)?.key === "interval" ? "" : `${intervalLabel(it.intervalDays)}・`}
                              {it.overdueDays}日越え
                            </span>
                            {it.nextMove && <span className="it-sub">次の一手: {it.nextMove}</span>}
                          </div>
                          <div className="it-choices">
                            <button type="button" className="btn small primary" disabled={busy === it.id} onClick={() => void review(it, "move", "")}>
                              動かす
                            </button>
                            <button type="button" className="btn small" disabled={busy === it.id} onClick={() => void review(it, "rest", "寝かせました")}>
                              寝かせる
                            </button>
                            <button type="button" className="btn small" disabled={busy === it.id} onClick={() => void review(it, "drop", "外しました(下の「外した項目」から戻せます)")}>
                              外す
                            </button>
                          </div>
                        </li>
                      ))}
                    </ul>
                    {!allGaps && gaps.length > REVIEW_SHOWN && (
                      <button type="button" className="link-btn it-more" onClick={() => setAllGaps(true)}>
                        ほか {gaps.length - REVIEW_SHOWN}件を見る
                      </button>
                    )}
                  </section>
                )}
              </div>
            )}
            <div className="it-groups">
              {groups.map(([cat, list]) => (
                <section key={cat ?? ""} className="it-group" aria-label={cat ?? "分類なし"}>
                  <h2 className="it-h2">
                    {cat ?? "分類なし"} <span>{list.length}</span>
                  </h2>
                  <ul className="it-list">
                    {list.map((it) => (
                      <li key={it.id} className="it-row">
                        <Link href={`/items/${it.id}`} className="it-row-link">
                          <span className="it-row-head">
                            <span className="it-name">{it.name}</span>
                            <RelationBadge it={it} />
                            {it.kind && <span className="it-kind">{it.kind}</span>}
                            {it.state === "resting" && <span className="it-state">{STATES.resting}</span>}
                          </span>
                          {it.what && <span className={`it-what${isTentative(it.what) ? " tentative" : ""}`}>{it.what}</span>}
                          {it.now && <span className={`it-now${isTentative(it.now) ? " tentative" : ""}`}>{it.now}</span>}
                          <ItemMeta it={it} today={today} />
                        </Link>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
            {dropped.length > 0 && (
              <details className="it-dropped">
                <summary>外した項目 {dropped.length}件</summary>
                <ul className="it-list">
                  {dropped.map((it) => (
                    <li key={it.id} className="it-row dropped">
                      <Link href={`/items/${it.id}`} className="it-name">
                        {it.name}
                      </Link>
                      <button type="button" className="link-btn" onClick={() => void review(it, "restore", "戻しました")}>
                        戻す
                      </button>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        )}
      </div>
    </>
  );
}
