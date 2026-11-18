"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import AttentionBell from "./AttentionBell";
import { showToast } from "./taskActions";
import { FRAME_COLORS } from "./FrameCard";
import {
  categoryOf,
  DAY_LABELS,
  MAX_CATEGORIES,
  MAX_NAME,
  MAX_SLOTS,
  RULE_KIND_LABELS,
  RULE_KINDS,
  slotLabel,
  type FrameSettings,
  type FrameSlot,
  type RuleKind,
} from "@/lib/frameRules";

interface Facet {
  value: string;
  count: number;
}
interface FrameTaskLite {
  id: string;
  title: string;
  tags: string[];
  project: string | null;
}
interface FramesData {
  settings: FrameSettings;
  tasks: FrameTaskLite[];
  facets: Record<RuleKind, Facet[]>;
}

const newId = (prefix: string) => `${prefix}${Math.random().toString(36).slice(2, 8)}`;

/**
 * テーマの枠の設定(#640)。決めるのは3つ。
 * 1. テーマ(名前と並び)。どのルールにも当たらないタスクを入れる先(「その他」)を1つ選べる
 * 2. ルール。今あるタスクの計画名・タグ・プロジェクトを、テーマに割り当てる(打ち込まずに選ぶ)
 * 3. 週の枠。テーマごとに「何曜の、何時から何時」
 * 「保存する」を押すまで、ホームの「いまの枠」は変わらない。件数は、書きかけの設定で数え直して出す
 */
export default function FramesView() {
  const router = useRouter();
  const [data, setData] = useState<FramesData | null>(null);
  const [draft, setDraft] = useState<FrameSettings | null>(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/frames");
      if (res.status === 401) {
        router.push("/login");
        return;
      }
      const body = (await res.json()) as FramesData;
      setData(body);
      // 書きかけがある間は、読み直しても上書きしない
      setDraft((d) => d ?? body.settings);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [router]);
  useEffect(() => {
    void load();
  }, [load]);

  // 手で直したテーマ(#752)は、この画面の保存とは別に持つので、書きかけかどうかの比べには入れない
  const plain = (s: FrameSettings) => JSON.stringify({ ...s, fixes: undefined });
  const dirty = !!data && !!draft && plain(data.settings) !== plain(draft);
  // 書きかけのまま画面を離れそうな時に、ブラウザの確かめを出す
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  /** 書きかけの設定で数え直した、テーマごとの件数(あなたの番のタスク) */
  const counts = useMemo(() => {
    const map = new Map<string | null, number>();
    // 手で直したテーマは、読み直した最新の物を使う(この画面の「戻す」で変わる)
    const s = data && draft ? { ...draft, fixes: data.settings.fixes } : null;
    if (data && s) for (const t of data.tasks) map.set(categoryOf(t, s), (map.get(categoryOf(t, s)) ?? 0) + 1);
    return map;
  }, [data, draft]);

  if (failed && !data) return <div className="empty">読み込めませんでした。電波の良い所で開き直してください</div>;
  if (!data || !draft) return <div className="empty">読み込み中…</div>;

  const edit = (patch: Partial<FrameSettings>) => {
    setDraft({ ...draft, ...patch });
    setError("");
  };
  const cats = draft.categories;
  const colorOf = (id: string) => `frame-c${Math.max(0, cats.findIndex((c) => c.id === id)) % FRAME_COLORS}`;

  // ---- テーマ ----
  const rename = (id: string, name: string) => edit({ categories: cats.map((c) => (c.id === id ? { ...c, name: name.slice(0, MAX_NAME) } : c)) });
  const move = (i: number, by: number) => {
    const next = [...cats];
    const [c] = next.splice(i, 1);
    next.splice(i + by, 0, c);
    edit({ categories: next });
  };
  const addCategory = () => edit({ categories: [...cats, { id: newId("c"), name: `テーマ${cats.length + 1}` }] });
  const removeCategory = (id: string) =>
    edit({
      categories: cats.filter((c) => c.id !== id),
      restId: draft.restId === id ? null : draft.restId,
      rules: draft.rules.filter((r) => r.categoryId !== id),
      slots: draft.slots.filter((s) => s.categoryId !== id),
    });

  // ---- ルール ----
  const ruleOf = (kind: RuleKind, value: string) => draft.rules.find((r) => r.kind === kind && r.value === value)?.categoryId ?? "";
  const assign = (kind: RuleKind, value: string, categoryId: string) => {
    const rest = draft.rules.filter((r) => !(r.kind === kind && r.value === value));
    edit({ rules: categoryId ? [...rest, { kind, value, categoryId }] : rest });
  };
  /** 一覧に出す値: 今あるタスクの値(多い順)と、ルールにだけ残っている値(今は0件) */
  const valuesOf = (kind: RuleKind): Facet[] => {
    const have = data.facets[kind] ?? [];
    const seen = new Set(have.map((f) => f.value));
    return [...have, ...draft.rules.filter((r) => r.kind === kind && !seen.has(r.value)).map((r) => ({ value: r.value, count: 0 }))];
  };

  // ---- 週の枠 ----
  const setSlot = (id: string, patch: Partial<FrameSlot>) => edit({ slots: draft.slots.map((s) => (s.id === id ? { ...s, ...patch } : s)) });
  const addSlot = () => edit({ slots: [...draft.slots, { id: newId("s"), categoryId: cats[0]?.id ?? "", days: [], start: "21:00", end: "23:00" }] });
  const toggleDay = (s: FrameSlot, d: number) => setSlot(s.id, { days: s.days.includes(d) ? s.days.filter((x) => x !== d) : [...s.days, d].sort((a, b) => a - b) });

  const save = async () => {
    setSaving(true);
    setError("");
    try {
      const res = await fetch("/api/frames", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(draft) });
      const body = (await res.json().catch(() => null)) as { settings?: FrameSettings; error?: string } | null;
      if (!res.ok || !body?.settings) {
        setError(body?.error ?? "保存できませんでした。もう一度押してください");
        return;
      }
      setData({ ...data, settings: body.settings });
      setDraft(body.settings);
      showToast({ id: "frames-saved", text: "テーマの設定を保存しました" });
      // 件数とルールの材料を取り直す(ホームの「いまの枠」は、ホームを開いた時に読む)
      void load();
    } catch {
      setError("保存できませんでした。電波の良い所で、もう一度押してください");
    } finally {
      setSaving(false);
    }
  };

  const unsorted = counts.get(null) ?? 0;
  return (
    <>
      <div className="page-header">
        <h1 className="view-title">テーマの設定</h1>
        <div className="header-tools">
          <Link href="/" className="header-link">
            ホームへ
          </Link>
          <AttentionBell />
        </div>
      </div>
      <p className="frames-lead">
        テーマの名前と、どのタスクをどのテーマに入れるか(ルール)を決めます。テーマごとに、やる時間の枠も決められます(任意)。枠の時間にホームを開くと、そのテーマのタスクが、やる順に出ます。
      </p>

      <section className="frames-section" aria-label="テーマ">
        <h2 className="frames-title">1. テーマ</h2>
        <p className="frames-note">件数は、あなたの番のタスク(Todo・Doing・判断待ち)の数です。下のルールを変えると、その場で数え直します。</p>
        <ul className="frames-cats">
          {cats.map((c, i) => (
            <li key={c.id} className={`frames-cat ${colorOf(c.id)}`} data-cat={c.id}>
              <span className="frames-cat-dot" aria-hidden />
              <input
                className="frames-cat-name"
                value={c.name}
                maxLength={MAX_NAME}
                onChange={(e) => rename(c.id, e.target.value)}
                aria-label={`テーマ${i + 1}の名前`}
              />
              <span className="frames-cat-count">{counts.get(c.id) ?? 0}件</span>
              <label className="frames-rest" title="どのルールにも当たらないタスクを、このテーマに入れる">
                <input type="radio" name="frames-rest" checked={draft.restId === c.id} onChange={() => edit({ restId: c.id })} />
                当たらない物を入れる
              </label>
              <span className="frames-cat-tools">
                <button type="button" className="btn small" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`${c.name}を上へ`}>
                  ↑
                </button>
                <button type="button" className="btn small" disabled={i === cats.length - 1} onClick={() => move(i, 1)} aria-label={`${c.name}を下へ`}>
                  ↓
                </button>
                <button type="button" className="btn small danger" disabled={cats.length <= 1} onClick={() => removeCategory(c.id)} aria-label={`${c.name}を消す`}>
                  消す
                </button>
              </span>
            </li>
          ))}
        </ul>
        <div className="frames-row-actions">
          <button type="button" className="btn" disabled={cats.length >= MAX_CATEGORIES} onClick={addCategory}>
            テーマを足す
          </button>
          {draft.restId !== null && (
            <button type="button" className="link-btn" onClick={() => edit({ restId: null })}>
              「当たらない物を入れる」を外す
            </button>
          )}
          {unsorted > 0 && <span className="frames-unsorted">どのテーマにも入らないタスク: {unsorted}件</span>}
        </div>
      </section>

      <section className="frames-section" aria-label="ルール">
        <h2 className="frames-title">2. ルール</h2>
        <p className="frames-note">
          今あるタスクの値を、テーマに割り当てます。計画名 → タグ → プロジェクトの順に見て、最初に当たったテーマに入ります。件数は、終わっていないタスクの数です。
        </p>
        <div className="frames-rules">
          {RULE_KINDS.map((kind) => {
            const values = valuesOf(kind);
            return (
              <div key={kind} className="frames-rule-group" data-kind={kind}>
                <h3 className="frames-subtitle">
                  {RULE_KIND_LABELS[kind]}
                  {kind === "plan" && <span className="frames-hint">題名の頭の【名前】</span>}
                </h3>
                {values.length === 0 ? (
                  <p className="frames-note">今は、割り当てる値がありません。</p>
                ) : (
                  <ul className="frames-rule-list">
                    {values.map((f) => {
                      const to = ruleOf(kind, f.value);
                      return (
                        <li key={f.value} className={`frames-rule ${to ? colorOf(to) : ""}`}>
                          <span className="frames-rule-value" title={f.value}>
                            {f.value}
                          </span>
                          <span className="frames-rule-count">{f.count}件</span>
                          <select value={to} onChange={(e) => assign(kind, f.value, e.target.value)} aria-label={`${RULE_KIND_LABELS[kind]}「${f.value}」のテーマ`}>
                            <option value="">—</option>
                            {cats.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.name}
                              </option>
                            ))}
                          </select>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <section className="frames-section" aria-label="週の枠">
        <h2 className="frames-title">3. 週の枠</h2>
        <p className="frames-note">毎週の、何曜の、何時から何時かを決めます。1つのテーマに、いくつでも置けます。時刻の決まった予定(時間枠つきのタスク)が重なった時は、予定を先に出します。</p>
        {draft.slots.length === 0 ? (
          <p className="frames-note">枠は、まだありません。</p>
        ) : (
          <ul className="frames-slots">
            {draft.slots.map((s, i) => (
              <li key={s.id} className={`frames-slot ${colorOf(s.categoryId)}`} data-slot={s.id}>
                <select value={s.categoryId} onChange={(e) => setSlot(s.id, { categoryId: e.target.value })} aria-label={`枠${i + 1}のテーマ`}>
                  {cats.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <span className="frames-days" role="group" aria-label={`枠${i + 1}の曜日`}>
                  {DAY_LABELS.map((label, d) => (
                    <button key={d} type="button" className={`chip-btn frames-day ${s.days.includes(d) ? "on" : ""}`} aria-pressed={s.days.includes(d)} onClick={() => toggleDay(s, d)}>
                      {label}
                    </button>
                  ))}
                </span>
                <span className="frames-times">
                  <input type="time" value={s.start} step={300} onChange={(e) => setSlot(s.id, { start: e.target.value })} aria-label={`枠${i + 1}の始まり`} />
                  <span aria-hidden>〜</span>
                  <input type="time" value={s.end} step={300} onChange={(e) => setSlot(s.id, { end: e.target.value })} aria-label={`枠${i + 1}の終わり`} />
                </span>
                <button type="button" className="btn small danger" onClick={() => edit({ slots: draft.slots.filter((x) => x.id !== s.id) })} aria-label={`枠${i + 1}(${s.days.length ? slotLabel(s) : "曜日なし"})を消す`}>
                  消す
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="frames-row-actions">
          <button type="button" className="btn" disabled={draft.slots.length >= MAX_SLOTS || cats.length === 0} onClick={addSlot}>
            枠を足す
          </button>
        </div>
      </section>

      <FixedList categories={cats} onChanged={() => void load()} />

      <div className="frames-save">
        <button type="button" className="btn primary" disabled={!dirty || saving} onClick={() => void save()}>
          {saving ? "保存しています…" : "保存する"}
        </button>
        {dirty && !saving && (
          <button type="button" className="btn" onClick={() => { setDraft(data.settings); setError(""); }}>
            元に戻す
          </button>
        )}
        <span className={`frames-state ${error ? "error" : ""}`} role="status">
          {error || (dirty ? "まだ保存していません" : "保存してあります")}
        </span>
      </div>
    </>
  );
}

interface FixListData {
  tasks: { taskId: string; seq: number | null; title: string; categoryId: string }[];
  labels: { label: string; categoryId: string }[];
  plans: { taskId: string; seq: number | null; title: string; action: "join" | "leave"; plan: string }[];
}

/**
 * 手で直した物(#752)。テーマのページで人間が直したテーマと、計画に入れた・外したタスク。
 * 「戻す」で、直す前に戻す(計画の出入りは、題名と親も前の形に戻す)。戻すのは、保存を待たずにすぐ効く
 */
function FixedList({ categories, onChanged }: { categories: { id: string; name: string }[]; onChanged: () => void }) {
  const [list, setList] = useState<FixListData | null>(null);
  const read = useCallback(async () => {
    try {
      const res = await fetch("/api/themes/fix");
      if (res.ok) setList((await res.json()) as FixListData);
    } catch {
      // 読めない時は、欄を出さない
    }
  }, []);
  useEffect(() => {
    void read();
  }, [read]);
  if (!list) return null;
  const nameOf = (id: string) => categories.find((c) => c.id === id)?.name ?? "(消したテーマ)";
  const seqOf = (seq: number | null) => (seq !== null ? `#${seq} ` : "");
  const undo = async (kind: "task" | "label" | "plan", key: string) => {
    const res = await fetch("/api/themes/fix", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "undo", kind, key }) });
    if (!res.ok) {
      showToast({ text: ((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? "戻せませんでした", tone: "error" });
      return;
    }
    showToast({ text: "直す前に戻しました" });
    await read();
    onChanged();
  };
  const empty = list.tasks.length + list.labels.length + list.plans.length === 0;
  return (
    <section className="frames-section" aria-label="手で直した物">
      <h2 className="frames-title">手で直した物</h2>
      <p className="frames-note">テーマのページで、1件ずつ直したテーマと、計画に入れた・外したタスクです。ルールより先に効き、AIは上書きしません。「戻す」で、直す前に戻ります。</p>
      {empty ? (
        <p className="frames-note">手で直した物は、ありません。</p>
      ) : (
        <ul className="frames-fixes">
          {list.labels.map((l) => (
            <li key={`l:${l.label}`} className="frames-fix">
              <span className="frames-fix-what">
                計画【{l.label}】→ {nameOf(l.categoryId)}
              </span>
              <button type="button" className="btn small" onClick={() => void undo("label", l.label)} aria-label={`計画【${l.label}】のテーマの直しを戻す`}>
                戻す
              </button>
            </li>
          ))}
          {list.tasks.map((t) => (
            <li key={`t:${t.taskId}`} className="frames-fix">
              <span className="frames-fix-what">
                {seqOf(t.seq)}
                {t.title} → {nameOf(t.categoryId)}
              </span>
              <button type="button" className="btn small" onClick={() => void undo("task", t.taskId)} aria-label={`${seqOf(t.seq)}${t.title} のテーマの直しを戻す`}>
                戻す
              </button>
            </li>
          ))}
          {list.plans.map((p) => (
            <li key={`p:${p.taskId}`} className="frames-fix">
              <span className="frames-fix-what">
                {seqOf(p.seq)}
                {p.title}: {p.plan}
                {p.action === "join" ? "に入れた" : "から外した"}
              </span>
              <button type="button" className="btn small" onClick={() => void undo("plan", p.taskId)} aria-label={`${seqOf(p.seq)}${p.title} の計画の出入りを戻す`}>
                戻す
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
