"use client";

import { useCallback, useEffect, useState } from "react";
import AttentionBell from "./AttentionBell";
import { showToast } from "./taskActions";
import { COMMON_KB, rankTerms, type GlossaryTerm } from "@/lib/glossary/model";

/**
 * 言葉の表のページ(#766)。どの AI も同じ意味で言葉を使うための表を、人間が決める・直す。
 * - 上に「承認待ちの案」(AI が出した案)。承認する・直して承認・取り下げる。直す案は、今の定義と並べて出す
 * - 表(共通・事業AI・開発AI…)を選んで、言葉を読む・足す・直す・消す(消した直後は取り消せる)
 * - 探すと、すべての表から探す(言葉・旧称・指す物・指さない物・例)
 */

interface Kb {
  id: string;
  name: string;
  approved: number;
  drafts: number;
}
type Draft = GlossaryTerm & { current: GlossaryTerm | null; proposerName: string | null };
interface View {
  kbs: Kb[];
  terms: GlossaryTerm[];
  drafts: Draft[];
}

/** 編集欄の中身。id があれば直す(承認する案なら approve) */
interface Form {
  mode: "add" | "edit" | "approve";
  id?: number;
  kb: string;
  term: string;
  means: string;
  notMeans: string;
  example: string;
  former: string;
}

async function send(url: string, method: string, body: unknown): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
  const data = ((await res?.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  return { ok: !!res?.ok, data };
}

const formOf = (mode: Form["mode"], kb: string, t?: GlossaryTerm): Form => ({
  mode,
  id: t?.id,
  kb: t?.kb ?? kb,
  term: t?.term ?? "",
  means: t?.means ?? "",
  notMeans: t?.notMeans ?? "",
  example: t?.example ?? "",
  former: t?.former.join("、") ?? "",
});

function TermForm({ form, kbs, onDone, onSaved }: { form: Form; kbs: Kb[]; onDone: () => void; onSaved: () => void }) {
  const [f, setF] = useState(form);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    const body = { kb: f.kb, term: f.term, means: f.means, notMeans: f.notMeans, example: f.example, former: f.former };
    const r =
      f.mode === "add"
        ? await send("/api/glossary", "POST", body)
        : f.mode === "approve"
          ? await send(`/api/glossary/${f.id}/approve`, "POST", body)
          : await send(`/api/glossary/${f.id}`, "PATCH", body);
    setBusy(false);
    if (!r.ok) {
      setError(typeof r.data.error === "string" ? r.data.error : "保存できませんでした");
      return;
    }
    showToast({ text: f.mode === "add" ? `言葉を足しました: ${f.term}` : f.mode === "approve" ? `直して承認しました: ${f.term}` : `言葉を直しました: ${f.term}` });
    onSaved();
    onDone();
  };
  const input = (key: "term" | "example" | "former", label: string, hint?: string) => (
    <label className="gl-field">
      <span>
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <input value={f[key]} onChange={(e) => setF({ ...f, [key]: e.target.value })} />
    </label>
  );
  const area = (key: "means" | "notMeans", label: string, hint?: string) => (
    <label className="gl-field">
      <span>
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <textarea rows={2} value={f[key]} onChange={(e) => setF({ ...f, [key]: e.target.value })} />
    </label>
  );
  return (
    <div
      className="gl-form"
      onKeyDown={(e) => {
        if (e.key === "Escape") onDone();
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void save();
      }}
    >
      <label className="gl-field">
        <span>どの表の言葉か</span>
        <select value={f.kb} onChange={(e) => setF({ ...f, kb: e.target.value })}>
          {kbs.map((k) => (
            <option key={k.id} value={k.id}>
              {k.name}
            </option>
          ))}
        </select>
      </label>
      {input("term", "言葉")}
      {area("means", "指す物", "ほかの AI が読んで、同じ物を思い浮かべられるように")}
      {area("notMeans", "指さない物(任意)", "取り違えやすい物")}
      {input("example", "例(任意)")}
      {input("former", "旧称(任意)", "前の呼び名。「、」で区切る")}
      {error && <p className="gl-error">{error}</p>}
      <div className="gl-form-actions">
        <button type="button" className="btn small" onClick={onDone}>
          やめる
        </button>
        <button type="button" className="btn small primary" disabled={busy || !f.term.trim() || !f.means.trim()} onClick={() => void save()}>
          {f.mode === "add" ? "足す" : f.mode === "approve" ? "直して承認する" : "保存する"}
        </button>
      </div>
    </div>
  );
}

const FIELD_LABEL: Record<string, string> = { notMeans: "指さない物", example: "例", former: "旧称" };

/**
 * 言葉の中身(指す物・指さない物・例・旧称)。changed に入る欄は、直す案で変わる欄として印を付ける。
 * removed に入る欄は、直す案で消える欄(今はあるが、案では空)。黙って消えないように「消す」と出す
 */
function TermBody({ t, changed, removed }: { t: GlossaryTerm; changed?: Set<string>; removed?: string[] }) {
  const mark = (k: string) => (changed?.has(k) ? " changed" : "");
  return (
    <dl className="gl-body">
      <dt>指す物</dt>
      <dd className={`gl-means${mark("means")}`}>{t.means}</dd>
      {t.notMeans && (
        <>
          <dt>指さない物</dt>
          <dd className={mark("notMeans")}>{t.notMeans}</dd>
        </>
      )}
      {t.example && (
        <>
          <dt>例</dt>
          <dd className={mark("example")}>{t.example}</dd>
        </>
      )}
      {t.former.length > 0 && (
        <>
          <dt>旧称</dt>
          <dd className={mark("former")}>{t.former.join("、")}</dd>
        </>
      )}
      {removed?.map((k) => (
        <span key={k} className="gl-removed-row">
          <dt>{FIELD_LABEL[k]}</dt>
          <dd className="gl-removed">消す</dd>
        </span>
      ))}
    </dl>
  );
}

/** 直す案で消える欄(今はあるが、案では空) */
function removedFields(d: GlossaryTerm, cur: GlossaryTerm): string[] {
  return [
    ...(cur.notMeans && !d.notMeans ? ["notMeans"] : []),
    ...(cur.example && !d.example ? ["example"] : []),
    ...(cur.former.length && !d.former.length ? ["former"] : []),
  ];
}

/** 直す案で変わる欄 */
function changedFields(d: GlossaryTerm, cur: GlossaryTerm): Set<string> {
  const out = new Set<string>();
  if (d.term !== cur.term) out.add("term");
  if (d.means !== cur.means) out.add("means");
  if ((d.notMeans ?? "") !== (cur.notMeans ?? "")) out.add("notMeans");
  if ((d.example ?? "") !== (cur.example ?? "")) out.add("example");
  if (d.former.join("、") !== cur.former.join("、")) out.add("former");
  return out;
}

export default function GlossaryView() {
  const [view, setView] = useState<View | null>(null);
  const [failed, setFailed] = useState(false);
  const [kb, setKb] = useState<string>(COMMON_KB);
  const [q, setQ] = useState("");
  const [form, setForm] = useState<Form | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/glossary").catch(() => null);
    if (!res?.ok) {
      setFailed(true);
      return;
    }
    setFailed(false);
    setView((await res.json()) as View);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const kbLabel = (id: string) => view?.kbs.find((k) => k.id === id)?.name ?? id;
  const remove = async (t: GlossaryTerm, label: string) => {
    const r = await send("/api/glossary/delete", "POST", { ids: [t.id] });
    if (!r.ok) {
      showToast({ text: typeof r.data.error === "string" ? r.data.error : "消せませんでした", tone: "error" });
      return;
    }
    void load();
    const rows = r.data.deleted;
    showToast({
      id: "gl-delete",
      text: label,
      action: {
        label: "取り消す",
        run: () =>
          void send("/api/glossary/restore", "POST", { rows }).then((u) => {
            showToast({ id: "gl-delete", text: u.ok ? "消した物を戻しました" : "戻せませんでした", tone: u.ok ? "info" : "error" });
            void load();
          }),
      },
    });
  };
  const approve = async (d: Draft) => {
    const r = await send(`/api/glossary/${d.id}/approve`, "POST", {});
    if (!r.ok) {
      showToast({ text: typeof r.data.error === "string" ? r.data.error : "承認できませんでした", tone: "error" });
      return;
    }
    showToast({ text: `承認しました: ${d.term}(${kbLabel(d.kb)}の表に入りました)` });
    void load();
  };

  if (failed) return <div className="empty">言葉の表を読めませんでした。開き直してください</div>;
  if (!view) return <div className="empty">読み込み中…</div>;
  const needle = q.trim();
  const shown = needle ? rankTerms(view.terms, needle) : view.terms.filter((t) => t.kb === kb);
  const cur = view.kbs.find((k) => k.id === kb) ?? view.kbs[0];

  const termItem = (t: GlossaryTerm) =>
    form?.mode === "edit" && form.id === t.id ? (
      <li key={t.id} className="gl-term">
        <TermForm form={form} kbs={view.kbs} onDone={() => setForm(null)} onSaved={() => void load()} />
      </li>
    ) : (
      <li key={t.id} className="gl-term">
        <div className="gl-term-main">
          <div className="gl-term-head">
            {needle && <span className="gl-kb">{kbLabel(t.kb)}</span>}
            <span className="gl-word">{t.term}</span>
          </div>
          <TermBody t={t} />
        </div>
        <div className="gl-actions">
          <button type="button" className="btn small" aria-label={`「${t.term}」を直す`} onClick={() => setForm(formOf("edit", t.kb, t))}>
            直す
          </button>
          <button type="button" className="btn small danger" aria-label={`「${t.term}」を消す`} onClick={() => void remove(t, `言葉を消しました: ${t.term}`)}>
            消す
          </button>
        </div>
      </li>
    );

  return (
    <>
      <div className="page-header">
        <h1 className="view-title">言葉の表</h1>
        <div className="header-tools">
          <AttentionBell />
        </div>
      </div>
      <div className="gl-page">
        <p className="gl-lead">
          どの AI も、同じ意味で言葉を使うための表です。AI は仕事の初めに、共通の言葉と自分の持ち場の言葉を毎回読みます。ほかの AI
          の言葉は、探す時だけ見ます。AI が出した案は、あなたが承認すると表に入ります。
        </p>

        {view.drafts.length > 0 && (
          <section className="gl-drafts" aria-label="承認待ちの案">
            <h2>
              承認待ちの案 <span className="gl-count">{view.drafts.length}</span>
            </h2>
            <ul className="gl-draft-list">
              {view.drafts.map((d) =>
                form?.mode === "approve" && form.id === d.id ? (
                  <li key={d.id} className="gl-draft">
                    <TermForm form={form} kbs={view.kbs} onDone={() => setForm(null)} onSaved={() => void load()} />
                  </li>
                ) : (
                  <li key={d.id} className="gl-draft">
                    <div className="gl-draft-head">
                      <span className="gl-kb">{kbLabel(d.kb)}</span>
                      <span className="gl-word">{d.term}</span>
                      <span className={`gl-kind ${d.current ? "change" : "new"}`}>{d.current ? "直す案" : "新しい言葉"}</span>
                      {d.proposerName && <span className="gl-by">{d.proposerName}の案</span>}
                    </div>
                    {d.current ? (
                      <div className="gl-compare">
                        <div className="gl-side">
                          <div className="gl-side-label">今</div>
                          {d.current.term !== d.term && <div className="gl-word small">{d.current.term}</div>}
                          <TermBody t={d.current} />
                        </div>
                        <div className="gl-side proposed">
                          <div className="gl-side-label">案</div>
                          {d.current.term !== d.term && <div className="gl-word small changed">{d.term}</div>}
                          <TermBody t={d} changed={changedFields(d, d.current)} removed={removedFields(d, d.current)} />
                        </div>
                      </div>
                    ) : (
                      <TermBody t={d} />
                    )}
                    {d.reason && <p className="gl-reason">案の訳: {d.reason}</p>}
                    <div className="gl-actions row">
                      <button type="button" className="btn small primary" aria-label={`「${d.term}」の案を承認する`} onClick={() => void approve(d)}>
                        承認する
                      </button>
                      <button type="button" className="btn small" aria-label={`「${d.term}」の案を直して承認する`} onClick={() => setForm(formOf("approve", d.kb, d))}>
                        直して承認
                      </button>
                      <button
                        type="button"
                        className="btn small danger"
                        aria-label={`「${d.term}」の案を取り下げる`}
                        onClick={() => void remove(d, `案を取り下げました: ${d.term}`)}
                      >
                        取り下げる
                      </button>
                    </div>
                  </li>
                )
              )}
            </ul>
          </section>
        )}

        <input
          className="gl-search"
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="言葉・旧称・説明で、すべての表から探す"
          aria-label="言葉の表を探す"
        />

        {!needle && (
          <nav className="gl-tabs" aria-label="表">
            {view.kbs.map((k) => (
              <button
                key={k.id}
                type="button"
                className={`gl-tab ${k.id === cur.id ? "on" : ""}`}
                aria-pressed={k.id === cur.id}
                onClick={() => {
                  setKb(k.id);
                  setForm(null);
                }}
              >
                {k.name}
                <span className="gl-tab-n">{k.approved}</span>
              </button>
            ))}
          </nav>
        )}

        <section className="gl-list-wrap" aria-label={needle ? "探した結果" : `${cur.name}の言葉`}>
          <div className="gl-list-head">
            <h2>{needle ? `「${needle}」で探した結果 ${shown.length}語` : `${cur.name}の言葉 ${shown.length}語`}</h2>
            {!needle && !(form?.mode === "add") && (
              <button type="button" className="btn small" onClick={() => setForm(formOf("add", cur.id))}>
                ＋ 言葉を足す
              </button>
            )}
          </div>
          {!needle && cur.id === COMMON_KB && <p className="gl-hint">共通の言葉は、すべての AI に毎回届きます。数が増えると、AI が毎回読む量が増えます。</p>}
          {!needle && cur.id !== COMMON_KB && <p className="gl-hint">{cur.name}だけに毎回届きます。ほかの AI は、探す時だけ見ます。</p>}
          {form?.mode === "add" && (
            <div className="gl-term gl-add">
              <TermForm form={form} kbs={view.kbs} onDone={() => setForm(null)} onSaved={() => void load()} />
            </div>
          )}
          {shown.length === 0 ? (
            <div className="empty">{needle ? `「${needle}」に合う言葉はありません` : "まだ言葉がありません。AI の案を承認するか、「＋ 言葉を足す」で足します"}</div>
          ) : (
            <ul className="gl-list">{shown.map(termItem)}</ul>
          )}
        </section>
      </div>
    </>
  );
}
