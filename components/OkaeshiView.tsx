"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import AttentionBell from "./AttentionBell";
import { fmtShort, todayLocal } from "./dates";
import {
  BOOK_LABELS,
  BOOKS,
  KIND_LABELS,
  KINDS,
  RETURN_LABELS,
  type Book,
  type Direction,
  type Kind,
  type OkaeshiPerson,
  type OkaeshiRecord,
  type ReturnState,
} from "@/lib/okaeshi/model";

/**
 * お返し帳(#382): 人にもらった物・してもらったことと、こちらから返した物を残す画面。
 * スマホで手早く足せるよう、上に足す欄を置く。人の名前を押すと、その人の記録だけになる
 */

/** 前に選んだ札を端末に覚える(私用と事業を行き来しないことが多い) */
const BOOK_KEY = "okaeshi:book";

interface Draft {
  book: Book;
  direction: Direction;
  date: string;
  person: string;
  what: string;
  kind: Kind;
  occasion: string;
  memo: string;
  /** 金額の目安。打った文字のまま持ち、送る先で円の数に読む */
  amount: string;
  returnState: ReturnState;
}

const emptyDraft = (book: Book): Draft => ({
  book,
  direction: "received",
  date: todayLocal(),
  person: "",
  what: "",
  kind: "item",
  occasion: "",
  memo: "",
  amount: "",
  returnState: "needed",
});

async function send(url: string, method: string, body?: unknown): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => null);
  const data = ((await res?.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  return { ok: !!res?.ok, status: res?.status ?? 0, data };
}

/** 足す欄と、1件を直す欄で使う */
function RecordForm({
  initial,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial: Draft;
  submitLabel: string;
  onSubmit: (d: Draft) => Promise<string | null>;
  onCancel?: () => void;
}) {
  const [d, setD] = useState(initial);
  const [more, setMore] = useState(!!(initial.occasion || initial.memo || initial.amount));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));
  const submit = async () => {
    setBusy(true);
    const err = await onSubmit(d);
    setBusy(false);
    setError(err ?? "");
    if (!err && !onCancel) setD((x) => ({ ...emptyDraft(x.book), direction: x.direction, date: x.date }));
  };
  return (
    <div className="okaeshi-form">
      <div className="okaeshi-row" role="group" aria-label="札">
        {BOOKS.map((b) => (
          <button key={b} type="button" className={`chip-btn ${d.book === b ? "on" : ""}`} aria-pressed={d.book === b} onClick={() => set("book", b)}>
            {BOOK_LABELS[b]}
          </button>
        ))}
        <span className="okaeshi-sep" />
        {(["received", "given"] as const).map((v) => (
          <button key={v} type="button" className={`chip-btn ${d.direction === v ? "on" : ""}`} aria-pressed={d.direction === v} onClick={() => set("direction", v)}>
            {v === "received" ? "もらった" : "こちらから"}
          </button>
        ))}
      </div>
      <label className="okaeshi-field">
        <span>{d.direction === "received" ? "誰から" : "誰へ"}</span>
        <input value={d.person} onChange={(e) => set("person", e.target.value)} list="okaeshi-people" maxLength={60} placeholder="例: 田中さん" />
      </label>
      <label className="okaeshi-field">
        <span>何を</span>
        <input value={d.what} onChange={(e) => set("what", e.target.value)} maxLength={200} placeholder={d.direction === "received" ? "例: 引っ越しを手伝ってもらった" : "例: お菓子を贈った"} />
      </label>
      <div className="okaeshi-row" role="group" aria-label="種類">
        {KINDS.map((k) => (
          <button key={k} type="button" className={`chip-btn ${d.kind === k ? "on" : ""}`} aria-pressed={d.kind === k} onClick={() => set("kind", k)}>
            {KIND_LABELS[k]}
          </button>
        ))}
      </div>
      <div className="okaeshi-row">
        <label className="okaeshi-date">
          <span>日付</span>
          <input type="date" value={d.date} onChange={(e) => set("date", e.target.value)} />
        </label>
        {d.direction === "received" && (
          <span className="okaeshi-row" role="group" aria-label="お返し">
            <span className="okaeshi-label">お返し</span>
            {(["needed", "none"] as const).map((r) => (
              <button key={r} type="button" className={`chip-btn ${d.returnState === r ? "on" : ""}`} aria-pressed={d.returnState === r} onClick={() => set("returnState", r)}>
                {RETURN_LABELS[r]}
              </button>
            ))}
          </span>
        )}
      </div>
      {more ? (
        <>
          <label className="okaeshi-field">
            <span>きっかけ</span>
            <input value={d.occasion} onChange={(e) => set("occasion", e.target.value)} maxLength={200} placeholder="例: 引っ越し祝い" />
          </label>
          <label className="okaeshi-field">
            <span>金額の目安(円)</span>
            <input value={d.amount} onChange={(e) => set("amount", e.target.value)} inputMode="numeric" maxLength={20} placeholder="例: 3000" />
          </label>
          <label className="okaeshi-field">
            <span>メモ</span>
            <textarea rows={2} value={d.memo} onChange={(e) => set("memo", e.target.value)} maxLength={1000} />
          </label>
        </>
      ) : (
        <button type="button" className="link-btn okaeshi-more" onClick={() => setMore(true)}>
          きっかけ・金額の目安・メモも書く
        </button>
      )}
      {error && (
        <p className="okaeshi-error" role="alert">
          {error}
        </p>
      )}
      <div className="okaeshi-actions">
        <button type="button" className="btn primary" disabled={busy || !d.person.trim() || !d.what.trim()} onClick={() => void submit()}>
          {busy ? "残しています…" : submitLabel}
        </button>
        {onCancel && (
          <button type="button" className="btn" onClick={onCancel}>
            やめる
          </button>
        )}
      </div>
    </div>
  );
}

const toDraft = (r: OkaeshiRecord): Draft => ({
  book: r.book,
  direction: r.direction,
  date: r.date,
  person: r.person,
  what: r.what,
  kind: r.kind,
  occasion: r.occasion ?? "",
  memo: r.memo ?? "",
  amount: r.amount === null ? "" : String(r.amount),
  returnState: r.returnState === "none" ? "none" : "needed",
});

export default function OkaeshiView() {
  const router = useRouter();
  const [book, setBook] = useState<Book | "all">("all");
  const [needs, setNeeds] = useState(false);
  const [person, setPerson] = useState<string | null>(null);
  const [records, setRecords] = useState<OkaeshiRecord[] | null>(null);
  const [people, setPeople] = useState<OkaeshiPerson[]>([]);
  const [failed, setFailed] = useState(false);
  const [lastBook, setLastBook] = useState<Book>("private");
  const [editing, setEditing] = useState<number | null>(null);
  const [returning, setReturning] = useState<number | null>(null);
  const [returnDraft, setReturnDraft] = useState({ what: "", on: todayLocal() });
  const [notice, setNotice] = useState("");

  // 絞り込みは URL に持つ(読み込み直しても、人ごとの画面のまま)
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const b = q.get("book");
    if (b === "private" || b === "business") setBook(b);
    setNeeds(q.get("needs") === "1");
    setPerson(q.get("person"));
    try {
      const saved = localStorage.getItem(BOOK_KEY);
      if (saved === "private" || saved === "business") setLastBook(saved);
    } catch {}
  }, []);

  const load = useCallback(async () => {
    const q = new URLSearchParams();
    if (book !== "all") q.set("book", book);
    if (needs) q.set("needs", "1");
    if (person) q.set("person", person);
    window.history.replaceState(window.history.state, "", `/okaeshi${q.size ? `?${q}` : ""}`);
    const { ok, status, data } = await send(`/api/okaeshi?${q}`, "GET");
    if (status === 401) return router.push("/login");
    if (!ok) return setFailed(true);
    setFailed(false);
    setRecords(data.records as OkaeshiRecord[]);
    // 人の候補は、絞り込みに関わらず札の全員(人ごとの画面でも、ほかの人へ移れる)
    if (!person) setPeople(data.people as OkaeshiPerson[]);
  }, [book, needs, person, router]);

  useEffect(() => {
    void load();
  }, [load]);

  const add = async (d: Draft): Promise<string | null> => {
    const { ok, data } = await send("/api/okaeshi", "POST", { ...d, returnState: d.direction === "received" ? d.returnState : undefined });
    if (!ok) return String(data.error ?? "残せませんでした。電波を確かめてください");
    try {
      localStorage.setItem(BOOK_KEY, d.book);
    } catch {}
    setLastBook(d.book);
    setNotice(`${d.person} の記録を残しました`);
    await load();
    return null;
  };
  const patch = async (id: number, body: Record<string, unknown>): Promise<string | null> => {
    const { ok, data } = await send(`/api/okaeshi/${id}`, "PATCH", body);
    if (!ok) return String(data.error ?? "直せませんでした。電波を確かめてください");
    await load();
    return null;
  };
  const remove = async (r: OkaeshiRecord) => {
    if (!window.confirm(`${r.person}「${r.what}」の記録を消しますか`)) return;
    await send(`/api/okaeshi/${r.id}`, "DELETE");
    await load();
  };

  const shownPerson = person ? people.find((p) => p.name === person) : undefined;
  return (
    <>
      <div className="page-header">
        <h1 className="view-title">お返し帳</h1>
        <div className="header-tools">
          <AttentionBell />
        </div>
      </div>
      <datalist id="okaeshi-people">
        {people.map((p) => (
          <option key={p.name} value={p.name} />
        ))}
      </datalist>
      <section className="okaeshi-card" aria-label="足す">
        {/* 人ごとの画面では、その人を入れておく */}
        <RecordForm key={`${lastBook}:${person ?? ""}`} initial={{ ...emptyDraft(lastBook), person: person ?? "" }} submitLabel="残す" onSubmit={add} />
        {notice && (
          <p className="okaeshi-notice" role="status">
            {notice}
          </p>
        )}
      </section>

      <div className="okaeshi-filters">
        <div className="okaeshi-row" role="group" aria-label="札で絞る">
          {(["all", ...BOOKS] as const).map((b) => (
            <button key={b} type="button" className={`chip-btn ${book === b ? "on" : ""}`} aria-pressed={book === b} onClick={() => setBook(b)}>
              {b === "all" ? "全部" : BOOK_LABELS[b]}
            </button>
          ))}
          <button type="button" className={`chip-btn ${needs ? "on" : ""}`} aria-pressed={needs} onClick={() => setNeeds((v) => !v)}>
            お返しが要る物だけ
          </button>
        </div>
        {person && (
          <div className="okaeshi-person">
            <b>{person}</b>
            {shownPerson && (
              <span>
                もらった {shownPerson.received}・こちらから {shownPerson.given}・お返しが要る {shownPerson.needed}
              </span>
            )}
            <button type="button" className="link-btn" onClick={() => setPerson(null)}>
              全員に戻す
            </button>
          </div>
        )}
      </div>

      {failed ? (
        <div className="empty">読み込めませんでした。電波を確かめてください</div>
      ) : records === null ? (
        <div className="empty">読み込み中…</div>
      ) : records.length === 0 ? (
        <div className="empty">{needs ? "お返しが要る物はありません" : "まだ記録がありません"}</div>
      ) : (
        <ul className="okaeshi-list">
          {records.map((r) =>
            editing === r.id ? (
              <li key={r.id} className="okaeshi-item editing">
                <RecordForm
                  initial={toDraft(r)}
                  submitLabel="直す"
                  onSubmit={async (d) => {
                    const err = await patch(r.id, { ...d, returnState: d.direction === "received" && r.returnState !== "done" ? d.returnState : undefined });
                    if (!err) setEditing(null);
                    return err;
                  }}
                  onCancel={() => setEditing(null)}
                />
              </li>
            ) : (
              <li key={r.id} className={`okaeshi-item ${r.returnState === "needed" ? "needed" : ""}`}>
                <div className="okaeshi-head">
                  <span className="okaeshi-date-text">{fmtShort(r.date)}</span>
                  <span className={`okaeshi-book book-${r.book}`}>{BOOK_LABELS[r.book]}</span>
                  <span className="okaeshi-dir">{r.direction === "received" ? "もらった" : "こちらから"}</span>
                  <button type="button" className="link-btn okaeshi-who" onClick={() => setPerson(r.person)}>
                    {r.person}
                  </button>
                  {r.returnState && <span className={`okaeshi-return return-${r.returnState}`}>お返し {RETURN_LABELS[r.returnState]}</span>}
                </div>
                <div className="okaeshi-what">
                  {r.what}
                  <span className="okaeshi-kind">{KIND_LABELS[r.kind]}</span>
                  {r.occasion && <span className="okaeshi-kind">{r.occasion}</span>}
                  {r.amount !== null && <span className="okaeshi-kind">目安 {r.amount.toLocaleString("ja-JP")}円</span>}
                </div>
                {r.returnState === "done" && (r.returnWhat || r.returnedOn) && (
                  <div className="okaeshi-returned">
                    返した: {r.returnWhat ?? ""}
                    {r.returnedOn && `(${fmtShort(r.returnedOn)})`}
                  </div>
                )}
                {r.memo && <div className="okaeshi-memo">{r.memo}</div>}
                {returning === r.id ? (
                  <div className="okaeshi-return-form">
                    <input value={returnDraft.what} onChange={(e) => setReturnDraft((x) => ({ ...x, what: e.target.value }))} placeholder="返した物" maxLength={200} />
                    <input type="date" value={returnDraft.on} onChange={(e) => setReturnDraft((x) => ({ ...x, on: e.target.value }))} />
                    <button
                      type="button"
                      className="btn primary"
                      onClick={async () => {
                        const err = await patch(r.id, { returnState: "done", returnWhat: returnDraft.what, returnedOn: returnDraft.on });
                        if (err) return window.alert(err);
                        setReturning(null);
                      }}
                    >
                      済みにする
                    </button>
                    <button type="button" className="btn" onClick={() => setReturning(null)}>
                      やめる
                    </button>
                  </div>
                ) : (
                  <div className="okaeshi-item-actions">
                    {r.returnState === "needed" && (
                      <>
                        <button
                          type="button"
                          className="link-btn"
                          onClick={() => {
                            setReturnDraft({ what: "", on: todayLocal() });
                            setReturning(r.id);
                          }}
                        >
                          返した
                        </button>
                        <button type="button" className="link-btn" onClick={() => void patch(r.id, { returnState: "none" })}>
                          要らない
                        </button>
                      </>
                    )}
                    <button type="button" className="link-btn" onClick={() => setEditing(r.id)}>
                      直す
                    </button>
                    <button type="button" className="link-btn danger" onClick={() => void remove(r)}>
                      消す
                    </button>
                  </div>
                )}
              </li>
            )
          )}
        </ul>
      )}
    </>
  );
}
