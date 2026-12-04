"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import AttentionBell from "./AttentionBell";
import ExternalLink from "./ExternalLink";
import { openTask } from "./taskActions";
import { dayWithDow, sinceLabel, untilLabel } from "./itemLabels";
import { actorInfo } from "./types";
import { RelationSelect } from "./ItemRelation";
import {
  CATEGORIES,
  INTERVALS,
  intervalLabel,
  isOpenTask,
  isTentative,
  KINDS,
  LIMITS,
  RELATION_HINTS,
  relationOf,
  STATES,
  type ItemDate,
  type ItemField,
  type ItemView as Item,
  type LinkedTask,
  type PlanStep,
} from "@/lib/items/model";

/**
 * もの・こと・人(#893)の項目の画面。
 * 上に様子(最後に関わった日・次の日付・間)と「やった」の1押し、計画の段取りと「タスクにする」、結び付いたタスクを置く。
 * 中身の欄は「直す」で開いて直す
 */

interface Mark {
  id: number;
  onDate: string;
  note: string | null;
  createdBy: string;
}
interface Detail {
  item: Item;
  tasks: LinkedTask[];
  marks: Mark[];
  today: string;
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

const STATUS_LABEL: Record<string, string> = { inbox: "Inbox", backlog: "Backlog", todo: "Todo", doing: "作業中", waiting: "判断待ち", done: "済み", archived: "片付け" };

/** 文の欄。「(仮)」の付いた値は、AI が置いた仮の値として印を付ける */
function Value({ label, value }: { label: string; value: string | null }) {
  if (!value) return null;
  return (
    <div className="it-kv">
      <dt>{label}</dt>
      <dd className={isTentative(value) ? "tentative" : undefined}>
        {value}
        {isTentative(value) && <span className="it-tentative-note">AI の仮の値</span>}
      </dd>
    </div>
  );
}

interface Draft {
  name: string;
  category: string;
  kind: string;
  what: string;
  want: string;
  measure: string;
  now: string;
  intervalDays: string;
  relation: string;
  nextMove: string;
  dates: ItemDate[];
  fields: ItemField[];
  refs: string[];
}
const draftOf = (it: Item): Draft => ({
  name: it.name,
  category: it.category ?? "",
  kind: it.kind ?? "",
  what: it.what ?? "",
  want: it.want ?? "",
  measure: it.measure ?? "",
  now: it.now ?? "",
  intervalDays: it.intervalDays ? String(it.intervalDays) : "",
  relation: it.relation ?? "",
  nextMove: it.nextMove ?? "",
  dates: it.dates,
  fields: it.fields,
  refs: it.refs,
});

/** 中身を直す欄。日付・型ごとの行・資料は、行を足し引きできる */
function EditForm({ item, onSaved, onCancel }: { item: Item; onSaved: (d: Detail) => void; onCancel: () => void }) {
  const [d, setD] = useState<Draft>(() => draftOf(item));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (k: keyof Draft) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setD({ ...d, [k]: e.target.value });
  const save = async () => {
    setBusy(true);
    const { ok, data } = await send(`/api/items/${item.id}`, "PATCH", {
      ...d,
      intervalDays: d.intervalDays || null,
      relation: d.relation || null,
      dates: d.dates.filter((x) => x.label.trim() || x.date.trim()),
      fields: d.fields.filter((x) => x.label.trim() || x.value.trim()),
      refs: d.refs.map((r) => r.trim()).filter(Boolean),
    });
    setBusy(false);
    if (!ok) return setError(String(data.error ?? "直せませんでした。電波を確かめてください"));
    onSaved(data as unknown as Detail);
  };
  const text = (k: keyof Draft, label: string, max: number, placeholder = "", area = false) => (
    <label className="it-field">
      <span>{label}</span>
      {area ? (
        <textarea value={d[k] as string} onChange={set(k)} maxLength={max} placeholder={placeholder} rows={2} />
      ) : (
        <input value={d[k] as string} onChange={set(k)} maxLength={max} placeholder={placeholder} />
      )}
    </label>
  );
  const presets = INTERVALS.some((i) => String(i.days) === d.intervalDays) || !d.intervalDays;
  return (
    <form
      className="it-edit"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {text("name", "名前", LIMITS.name)}
      <div className="it-field-row">
        <label className="it-field">
          <span>分類</span>
          <input value={d.category} onChange={set("category")} list="it-categories" maxLength={LIMITS.category} />
        </label>
        <label className="it-field">
          <span>型</span>
          <input value={d.kind} onChange={set("kind")} list="it-kinds" maxLength={LIMITS.kind} />
        </label>
      </div>
      <datalist id="it-categories">
        {CATEGORIES.map((c) => (
          <option key={c} value={c} />
        ))}
      </datalist>
      <datalist id="it-kinds">
        {KINDS.map((k) => (
          <option key={k} value={k} />
        ))}
      </datalist>
      {text("what", "どういう物", LIMITS.what, "", true)}
      {text("want", "どうなりたいか", LIMITS.want, "", true)}
      {text("measure", "目安(届いたかを確かめられる印)", LIMITS.measure, "例: 英語で30分話せる")}
      {text("now", "今", LIMITS.now, "", true)}
      {text("nextMove", "次の一手", LIMITS.nextMove)}
      <RelationSelect value={d.relation} onChange={(v) => setD({ ...d, relation: v })} />
      <label className="it-field">
        <span>間(どのくらいの間で関わりたいか)</span>
        <select value={presets ? d.intervalDays : "custom"} onChange={(e) => setD({ ...d, intervalDays: e.target.value === "custom" ? d.intervalDays || "21" : e.target.value })}>
          <option value="">決めない</option>
          {INTERVALS.map((i) => (
            <option key={i.days} value={String(i.days)}>
              {i.label}
            </option>
          ))}
          <option value="custom">日数で決める</option>
        </select>
      </label>
      {!presets && (
        <label className="it-field">
          <span>日数</span>
          <input inputMode="numeric" value={d.intervalDays} onChange={set("intervalDays")} />
        </label>
      )}
      <fieldset className="it-rows">
        <legend>日付(記念日・決まった日など。MM-DD は毎年)</legend>
        {d.dates.map((x, i) => (
          <div key={i} className="it-pair">
            <input aria-label="日付の名前" value={x.label} placeholder="例: 誕生日" maxLength={LIMITS.label} onChange={(e) => setD({ ...d, dates: d.dates.map((y, j) => (j === i ? { ...y, label: e.target.value } : y)) })} />
            <input aria-label="日付" value={x.date} placeholder="05-12 か 2027-03-01" onChange={(e) => setD({ ...d, dates: d.dates.map((y, j) => (j === i ? { ...y, date: e.target.value } : y)) })} />
            <button type="button" className="link-btn danger" aria-label="この日付を消す" onClick={() => setD({ ...d, dates: d.dates.filter((_, j) => j !== i) })}>
              ×
            </button>
          </div>
        ))}
        {d.dates.length < LIMITS.dates && (
          <button type="button" className="link-btn" onClick={() => setD({ ...d, dates: [...d.dates, { label: "", date: "" }] })}>
            ＋ 日付を足す
          </button>
        )}
      </fieldset>
      <fieldset className="it-rows">
        <legend>型ごとの行(決まった世話と前回の日・決める人 など)</legend>
        {d.fields.map((x, i) => (
          <div key={i} className="it-pair">
            <input aria-label="行の名前" value={x.label} placeholder="例: 決める人" maxLength={LIMITS.label} onChange={(e) => setD({ ...d, fields: d.fields.map((y, j) => (j === i ? { ...y, label: e.target.value } : y)) })} />
            <input aria-label="行の中身" value={x.value} maxLength={LIMITS.value} onChange={(e) => setD({ ...d, fields: d.fields.map((y, j) => (j === i ? { ...y, value: e.target.value } : y)) })} />
            <button type="button" className="link-btn danger" aria-label="この行を消す" onClick={() => setD({ ...d, fields: d.fields.filter((_, j) => j !== i) })}>
              ×
            </button>
          </div>
        ))}
        {d.fields.length < LIMITS.fields && (
          <button type="button" className="link-btn" onClick={() => setD({ ...d, fields: [...d.fields, { label: "", value: "" }] })}>
            ＋ 行を足す
          </button>
        )}
      </fieldset>
      <fieldset className="it-rows">
        <legend>資料(URL・パス)</legend>
        {d.refs.map((r, i) => (
          <div key={i} className="it-pair one">
            <input aria-label="資料" value={r} onChange={(e) => setD({ ...d, refs: d.refs.map((y, j) => (j === i ? e.target.value : y)) })} />
            <button type="button" className="link-btn danger" aria-label="この資料を消す" onClick={() => setD({ ...d, refs: d.refs.filter((_, j) => j !== i) })}>
              ×
            </button>
          </div>
        ))}
        {d.refs.length < LIMITS.refs && (
          <button type="button" className="link-btn" onClick={() => setD({ ...d, refs: [...d.refs, ""] })}>
            ＋ 資料を足す
          </button>
        )}
      </fieldset>
      {error && (
        <p className="it-error" role="alert">
          {error}
        </p>
      )}
      <div className="it-actions">
        <button type="submit" className="btn primary" disabled={busy || !d.name.trim()}>
          保存する
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          やめる
        </button>
      </div>
    </form>
  );
}

/** 計画の段取り。書き足し・直し・消しはその場で保存する。タスクにすると、項目に結び付いたタスクが起きる */
function Plan({ item, tasks, onChange }: { item: Item; tasks: LinkedTask[]; onChange: (d: Detail) => void }) {
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const savePlan = async (plan: PlanStep[]) => {
    const { ok, data } = await send(`/api/items/${item.id}`, "PATCH", { plan });
    if (!ok) return setError(String(data.error ?? "直せませんでした"));
    setError("");
    onChange(data as unknown as Detail);
  };
  const start = async (index: number) => {
    const { ok, data } = await send(`/api/items/${item.id}/steps`, "POST", { index });
    if (!ok) return setError(String(data.error ?? "タスクにできませんでした"));
    const r = await send(`/api/items/${item.id}`, "GET");
    if (r.ok) onChange(r.data as unknown as Detail);
  };
  const taskOf = (id: string | null) => (id ? tasks.find((t) => t.id === id) : undefined);
  return (
    <section className="it-section" aria-label="計画">
      <h2 className="it-h2">計画</h2>
      {item.measure ? (
        <p className={`it-measure${isTentative(item.measure) ? " tentative" : ""}`}>
          <span className="it-label">目安</span>
          {item.measure}
        </p>
      ) : (
        <p className="it-hint">目安(届いたかを確かめられる印)は「直す」で書けます</p>
      )}
      <ol className="it-steps">
        {item.plan.map((s, i) => {
          const t = taskOf(s.taskId);
          return (
            <li key={i} className={t && !isOpenTask(t) ? "done" : undefined}>
              <span className="it-step-text">{s.text}</span>
              <span className="it-step-tools">
                {t ? (
                  <button type="button" className="it-task-chip" onClick={() => openTask(t.id)}>
                    #{t.seq} {STATUS_LABEL[t.status] ?? t.status}
                  </button>
                ) : (
                  <button type="button" className="btn small" onClick={() => void start(i)}>
                    タスクにする
                  </button>
                )}
                <button type="button" className="link-btn danger" aria-label={`段取り ${i + 1} を消す`} onClick={() => void savePlan(item.plan.filter((_, j) => j !== i))}>
                  ×
                </button>
              </span>
            </li>
          );
        })}
      </ol>
      {item.plan.length < LIMITS.plan && (
        <form
          className="it-step-add"
          onSubmit={(e) => {
            e.preventDefault();
            if (!draft.trim()) return;
            void savePlan([...item.plan, { text: draft.trim(), taskId: null }]).then(() => setDraft(""));
          }}
        >
          <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="段取りを足す(目安までの2〜3個)" maxLength={LIMITS.step} aria-label="段取りを足す" />
          <button type="submit" className="btn small" disabled={!draft.trim()}>
            足す
          </button>
        </form>
      )}
      {error && (
        <p className="it-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

export default function ItemView({ id }: { id: number }) {
  const router = useRouter();
  const [d, setD] = useState<Detail | null>(null);
  const [failed, setFailed] = useState("");
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState("");
  const [notice, setNotice] = useState("");
  const [newTask, setNewTask] = useState("");

  const load = useCallback(async () => {
    const { ok, data } = await send(`/api/items/${id}`, "GET");
    if (!ok) return setFailed(String(data.error ?? "読み込めませんでした。電波を確かめてください"));
    setFailed("");
    setD(data as unknown as Detail);
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  if (failed) return <div className="empty">{failed === "not found" ? "この項目は見つかりません" : failed}</div>;
  if (!d) return <div className="empty">読み込み中…</div>;
  const { item: it, tasks, marks, today } = d;

  const did = async () => {
    const { ok, data } = await send(`/api/items/${id}/marks`, "POST", { note });
    if (!ok) return setNotice(String(data.error ?? "残せませんでした"));
    setNote("");
    setNotice("やった日を残しました");
    await load();
  };
  const undoMark = async (m: Mark) => {
    await send(`/api/items/${id}/marks?mark=${m.id}`, "DELETE");
    await load();
  };
  const review = async (action: string, done: string) => {
    const { ok, data } = await send(`/api/items/${id}/review`, "POST", { action });
    if (!ok) return setNotice(String(data.error ?? "選べませんでした"));
    const task = data.task as { seq: number | null; title: string } | null;
    setNotice(task ? `タスク #${task.seq} ${task.title} を起こしました` : done);
    await load();
  };
  const addTask = async () => {
    const title = newTask.trim();
    if (!title) return;
    const r = await send("/api/tasks", "POST", { title, status: "todo", project: it.category === "趣味" ? "hobby" : "private" });
    const t = r.data.task as { id: string } | undefined;
    if (!r.ok || !t) return setNotice(String(r.data.error ?? "タスクを起こせませんでした"));
    await send("/api/items/link", "PUT", { taskId: t.id, itemId: id });
    setNewTask("");
    await load();
  };
  const remove = async () => {
    if (!window.confirm(`「${it.name}」を消しますか(結び付いたタスクは消えません)`)) return;
    const { ok } = await send(`/api/items/${id}`, "DELETE");
    if (ok) router.push("/items");
  };
  const open = tasks.filter(isOpenTask);
  const closed = tasks.filter((t) => !isOpenTask(t));
  const rel = relationOf(it);

  return (
    <>
      <div className="page-header">
        <h1 className="view-title">{it.name}</h1>
        <div className="header-tools">
          <AttentionBell />
        </div>
      </div>
      <div className="it-wrap it-page">
        <Link href="/items" className="it-back">
          ← もの・こと・人
        </Link>
        <p className="it-chips">
          {it.category && <span className="it-kind">{it.category}</span>}
          {it.kind && <span className="it-kind">{it.kind}</span>}
          {it.state !== "active" && (
            <span className="it-state">
              {STATES[it.state]}
              {it.state === "resting" && it.restUntil ? `(${dayWithDow(it.restUntil)}まで)` : ""}
            </span>
          )}
        </p>
        <dl className="it-glance">
          <div>
            <dt>最後に関わった日</dt>
            <dd>{it.lastTouched ? `${dayWithDow(it.lastTouched)}・${sinceLabel(it.lastTouched, today)}` : "まだ無い"}</dd>
          </div>
          <div>
            <dt>次の日付</dt>
            <dd>{it.next ? `${dayWithDow(it.next.date)}・${untilLabel(it.next.date, today)}(${it.next.label})` : "無い"}</dd>
          </div>
          <div>
            <dt>関わり方</dt>
            <dd>
              {rel ? rel.label : "決めていない"}
              {rel && <span className="it-glance-note">{rel.auto ? "間と日付から読みました。「直す」で決められます" : RELATION_HINTS[rel.key]}</span>}
            </dd>
          </div>
          <div>
            <dt>間</dt>
            <dd>
              {it.intervalDays ? intervalLabel(it.intervalDays) : "決めていない"}
              {it.overdueDays !== null && <b className="it-over">{it.overdueDays}日越え</b>}
            </dd>
          </div>
        </dl>
        <form
          className="it-did"
          onSubmit={(e) => {
            e.preventDefault();
            void did();
          }}
        >
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="ひとこと(任意。例: 電話した)" maxLength={LIMITS.note} aria-label="やった事のひとこと" />
          <button type="submit" className="btn primary">
            やった
          </button>
        </form>
        {notice && (
          <p className="it-notice" role="status">
            {notice}
          </p>
        )}

        {/* 広い画面では2列にする(左: 計画とタスク・右: 中身とやったの記録)。1列だと右に余白が多かった(#893 の差し戻し) */}
        <div className="it-cols">
          <div className="it-col">
            <Plan item={it} tasks={tasks} onChange={setD} />

            <section className="it-section" aria-label="結び付いたタスク">
              <h2 className="it-h2">
                結び付いたタスク <span>{open.length}</span>
              </h2>
              {open.length === 0 && <p className="it-hint">開いているタスクはありません</p>}
              <ul className="it-tasks">
                {open.map((t) => (
                  <li key={t.id}>
                    <button type="button" className="it-task" onClick={() => openTask(t.id)}>
                      <span className="it-task-seq">#{t.seq}</span>
                      <span className="it-task-title">{t.title}</span>
                      <span className="it-task-meta">
                        {STATUS_LABEL[t.status] ?? t.status}
                        {t.dueDate ? `・締切 ${dayWithDow(t.dueDate)}` : t.scheduledDate ? `・予定 ${dayWithDow(t.scheduledDate)}` : ""}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              <form
                className="it-step-add"
                onSubmit={(e) => {
                  e.preventDefault();
                  void addTask();
                }}
              >
                <input value={newTask} onChange={(e) => setNewTask(e.target.value)} placeholder="この項目のタスクを起こす" maxLength={200} aria-label="この項目のタスクを起こす" />
                <button type="submit" className="btn small" disabled={!newTask.trim()}>
                  起こす
                </button>
              </form>
              {closed.length > 0 && (
                <details className="it-closed">
                  <summary>済んだタスク {closed.length}件</summary>
                  <ul className="it-tasks">
                    {closed.map((t) => (
                      <li key={t.id}>
                        <button type="button" className="it-task done" onClick={() => openTask(t.id)}>
                          <span className="it-task-seq">#{t.seq}</span>
                          <span className="it-task-title">{t.title}</span>
                          <span className="it-task-meta">{t.completedOn ? `${dayWithDow(t.completedOn)}に済んだ` : STATUS_LABEL[t.status]}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </section>

          </div>
          <div className="it-col">
            <section className="it-section" aria-label="中身">
              <h2 className="it-h2">
                中身
                {!editing && (
                  <button type="button" className="link-btn it-edit-btn" onClick={() => setEditing(true)}>
                    直す
                  </button>
                )}
              </h2>
              {editing ? (
                <EditForm
                  item={it}
                  onSaved={(n) => {
                    setD(n);
                    setEditing(false);
                    setNotice("直しました");
                  }}
                  onCancel={() => setEditing(false)}
                />
              ) : (
                <dl className="it-kvs">
                  <Value label="どういう物" value={it.what} />
                  <Value label="どうなりたいか" value={it.want} />
                  <Value label="今" value={it.now} />
                  <Value label="次の一手" value={it.nextMove} />
                  {it.dates.map((x, i) => (
                    <Value key={`d${i}`} label={x.label} value={/^\d{2}-\d{2}$/.test(x.date) ? `毎年 ${x.date.replace("-", "/")}` : x.date.replace(/-/g, "/")} />
                  ))}
                  {it.fields.map((x, i) => (
                    <Value key={`f${i}`} label={x.label} value={x.value} />
                  ))}
                  {it.refs.length > 0 && (
                    <div className="it-kv">
                      <dt>資料</dt>
                      <dd>
                        {it.refs.map((r) =>
                          /^https?:\/\//.test(r) ? (
                            <ExternalLink key={r} href={r} className="it-ref">
                              {r}
                            </ExternalLink>
                          ) : (
                            <span key={r} className="it-ref">
                              {r}
                            </span>
                          )
                        )}
                      </dd>
                    </div>
                  )}
                </dl>
              )}
            </section>

            <section className="it-section" aria-label="やったの記録">
              <h2 className="it-h2">
                やったの記録 <span>{marks.length}</span>
              </h2>
              {marks.length === 0 ? (
                <p className="it-hint">タスクにしないでやった事は、上の「やった」で日付だけ残せます</p>
              ) : (
                <ul className="it-marks">
                  {marks.map((m) => (
                    <li key={m.id}>
                      <span>{dayWithDow(m.onDate)}</span>
                      <span className="it-mark-note">{m.note ?? ""}</span>
                      <span className="it-mark-who">{actorInfo(m.createdBy).label}</span>
                      <button type="button" className="link-btn danger" aria-label={`${m.onDate} のやったを消す`} onClick={() => void undoMark(m)}>
                        ×
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

          </div>
        </div>
        <div className="it-foot">
          {it.state === "active" ? (
            <button type="button" className="link-btn" onClick={() => void review("drop", "外しました")}>
              外す(間が空いても出さない)
            </button>
          ) : (
            <button type="button" className="link-btn" onClick={() => void review("restore", "見ている項目に戻しました")}>
              見ている項目に戻す
            </button>
          )}
          <button type="button" className="link-btn danger" onClick={() => void remove()}>
            消す
          </button>
        </div>
      </div>
    </>
  );
}
