"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { fetchWithTimeout, jaError, showToast } from "./taskActions";

/** サーバーの形(lib/clone/store.ts・lib/clone/state.ts)と同じ */
type Weight = "high" | "mid" | "low";
interface Want {
  id: number;
  text: string;
  reason: string;
  weight: Weight;
  status: "proposed" | "decided" | "dropped";
  edited: boolean;
  replacesId: number | null;
  replacesText: string | null;
}
interface Note {
  id: number;
  text: string;
  why: string;
}
interface WantStats {
  proposed: number;
  asIs: number;
  edited: number;
  dropped: number;
  pending: number;
  asIsRate: number | null;
}
interface ReviewStats {
  week: WantStats;
  all: WantStats;
  weekUsd: number;
}
interface Run {
  id: number;
  kind: "wants" | "review";
  trigger: "weekly" | "button";
  status: "running" | "ok" | "failed" | "skipped";
  startedAt: string;
  usd: number;
  summary: string | null;
  error: string | null;
}
interface State {
  wants: { proposed: Want[]; decided: Want[]; dropped: Want[] };
  notes: { proposed: Note[]; adopted: Note[] };
  lastReview: { at: string; summary: string | null; stats: ReviewStats | null } | null;
  runs: Run[];
  running: boolean;
  nextWeeklyAt: string;
  keySet: boolean;
  spend: { usd: number; cloneUsd: number; cap: number };
  limits: { text: number };
}

const WEIGHTS: Weight[] = ["high", "mid", "low"];
const WEIGHT_LABEL: Record<Weight, string> = { high: "高", mid: "中", low: "低" };
const KIND_LABEL: Record<Run["kind"], string> = { wants: "表を見直す", review: "週のふり返り" };
const STATUS_LABEL: Record<Run["status"], string> = { running: "動いています", ok: "済んだ", failed: "失敗", skipped: "止めた" };
/** 日本時間の「12/9 21:30」 */
function jst(iso: string): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date(iso))
      .map((x) => [x.type, x.value])
  );
  return `${p.month}/${p.day} ${p.hour}:${p.minute}`;
}
const pct = (r: number | null) => (r === null ? "—" : `${Math.round(r * 100)}%`);
const usd = (n: number) => `${n.toFixed(2)}ドル`;
/** 動いている間に読み直す間隔 */
const RUNNING_POLL_MS = 3000;

/**
 * クローン(#1261)。人間のやりたい事を読み取り、表の案を出す AI。段1では案を出すだけで、決めるのは人間。
 * 案は「決める・直す・外す」、決めた物は「直す・外す」、外した物は「戻す」。週のふり返りの決まりの案は「採る・外す」
 */
export default function CloneView() {
  const router = useRouter();
  const [state, setState] = useState<State | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  // 直している行と、その下書き
  const [editing, setEditing] = useState<number | null>(null);
  const [draft, setDraft] = useState<{ text: string; weight: Weight }>({ text: "", weight: "mid" });

  const load = useCallback(async () => {
    try {
      const res = await fetchWithTimeout("/api/clone");
      if (res.status === 401) {
        router.push("/login");
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      setState((await res.json()) as State);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [router]);
  useEffect(() => {
    void load();
  }, [load]);
  // 動いている間は、終わるまで読み直す
  const running = !!state?.running;
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => void load(), RUNNING_POLL_MS);
    return () => clearInterval(t);
  }, [running, load]);

  /** 送って、返った state で画面を替える。断られたら知らせる */
  const send = async (key: string, url: string, body: unknown): Promise<{ run?: Run } | null> => {
    setBusy(key);
    try {
      const res = await fetchWithTimeout(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = (await res.json().catch(() => null)) as { state?: State; run?: Run; error?: string } | null;
      if (!res.ok) {
        showToast({ text: `できませんでした: ${jaError(data?.error ?? String(res.status))}`, tone: "error" });
        if (res.status === 409) void load();
        return null;
      }
      if (data?.state) setState(data.state);
      return data;
    } catch {
      showToast({ text: "つながらないため送れませんでした。電波の良い所でもう一度押してください", tone: "error" });
      return null;
    } finally {
      setBusy(null);
    }
  };

  const review = async () => {
    const r = await send("run", "/api/clone/run", { kind: "wants" });
    if (r?.run?.status === "skipped") showToast({ text: r.run.error ?? "動かせませんでした", tone: "error" });
    else if (r?.run) showToast({ text: "クローンが表を見直しています。終わると案が出ます" });
  };
  const want = (w: Want, action: string, extra: Record<string, unknown> = {}) => send(`w${w.id}`, `/api/clone/wants/${w.id}`, { action, ...extra });
  const note = (n: Note, action: "adopt" | "drop") => send(`n${n.id}`, `/api/clone/notes/${n.id}`, { action });
  const startEdit = (w: Want) => {
    setDraft({ text: w.text, weight: w.weight });
    setEditing(w.id);
  };
  const saveEdit = async (w: Want) => {
    const r = await want(w, "edit", { text: draft.text, weight: draft.weight });
    if (r) setEditing(null);
  };

  if (!state) {
    return (
      <div className="clone-page">
        <div className="page-header">
          <h1 className="view-title">クローン</h1>
        </div>
        {failed ? (
          <div className="ai-stale" role="status">
            読み込めませんでした
            <button type="button" className="btn small" onClick={() => void load()}>
              読み直す
            </button>
          </div>
        ) : (
          <div className="empty">読み込み中…</div>
        )}
      </div>
    );
  }

  const max = state.limits.text;
  /** 1行。案・決めた物・外した物で、出すボタンを変える */
  const row = (w: Want, place: "proposed" | "decided" | "dropped") => (
    <li key={w.id} className={`clone-row${place === "dropped" ? " dropped" : ""}`} data-id={w.id}>
      <div className="clone-row-main">
        <span className={`clone-weight ${w.weight}`} aria-label={`重み ${WEIGHT_LABEL[w.weight]}`}>
          {WEIGHT_LABEL[w.weight]}
        </span>
        <span className="clone-text">{w.text}</span>
        {w.edited && place !== "proposed" && <span className="clone-tag">直した</span>}
      </div>
      {w.replacesText && place === "proposed" && <div className="clone-sub">「{w.replacesText}」の言い直しです。決めると、元の物は外れます</div>}
      <div className="clone-reason">訳: {w.reason}</div>
      {editing === w.id ? (
        <div className="clone-edit">
          <textarea
            className="clone-textarea"
            aria-label="やりたい事"
            rows={2}
            maxLength={max}
            value={draft.text}
            onChange={(e) => setDraft((d) => ({ ...d, text: e.target.value }))}
          />
          <div className="clone-actions">
            <span className="clone-weights" role="group" aria-label="重み">
              {WEIGHTS.map((k) => (
                <button key={k} type="button" className="btn small" aria-pressed={draft.weight === k} onClick={() => setDraft((d) => ({ ...d, weight: k }))}>
                  {WEIGHT_LABEL[k]}
                </button>
              ))}
            </span>
            <span className="clone-count">
              {draft.text.length}/{max}
            </span>
          </div>
          <div className="clone-actions">
            <button type="button" className="btn small primary" disabled={busy === `w${w.id}` || !draft.text.trim()} onClick={() => void saveEdit(w)}>
              直して決める
            </button>
            <button type="button" className="btn small" onClick={() => setEditing(null)}>
              やめる
            </button>
          </div>
        </div>
      ) : (
        <div className="clone-actions">
          {place === "proposed" && (
            <button type="button" className="btn small primary" disabled={busy === `w${w.id}`} onClick={() => void want(w, "decide")}>
              決める
            </button>
          )}
          {place !== "dropped" && (
            <button type="button" className="btn small" disabled={busy === `w${w.id}`} onClick={() => startEdit(w)}>
              直す
            </button>
          )}
          {place !== "dropped" ? (
            <button type="button" className="btn small" disabled={busy === `w${w.id}`} onClick={() => void want(w, "drop")}>
              外す
            </button>
          ) : (
            <button type="button" className="btn small" disabled={busy === `w${w.id}`} onClick={() => void want(w, "undrop")}>
              戻す
            </button>
          )}
        </div>
      )}
    </li>
  );

  const { proposed, decided, dropped } = state.wants;
  const stats = state.lastReview?.stats ?? null;
  const statRows: [string, keyof WantStats][] = [
    ["出した案", "proposed"],
    ["そのまま決めた", "asIs"],
    ["直して決めた", "edited"],
    ["外した", "dropped"],
    ["まだ見ていない", "pending"],
  ];

  return (
    <div className="clone-page">
      <div className="page-header">
        <h1 className="view-title">クローン</h1>
        <div className="header-tools">
          <button type="button" className="btn small primary clone-run" disabled={state.running || busy === "run"} onClick={() => void review()}>
            {state.running ? "動いています…" : "表を見直す"}
          </button>
        </div>
      </div>
      <p className="clone-lead">
        あなたの記録を読み、やりたい事の表の案を出す AI です。今の段では案を出すだけです。決めるのは、あなたです。
        <Link href="/ai" className="link-btn">
          AI の画面へ
        </Link>
      </p>
      {state.running && (
        <div className="clone-status" role="status">
          クローンが動いています。終わると、ここに案が出ます。
        </div>
      )}
      {!state.keySet && (
        <div className="clone-status" role="status">
          API の鍵がまだありません。受付の設定で鍵を入れると動きます。
        </div>
      )}
      {failed && (
        <div className="ai-stale" role="status">
          読み直せませんでした
          <button type="button" className="btn small" onClick={() => void load()}>
            読み直す
          </button>
        </div>
      )}

      <section className="clone-sec" aria-label="案">
        <h2 className="clone-h">案({proposed.length})</h2>
        {proposed.length === 0 ? (
          <div className="clone-empty">案はありません。「表を見直す」を押すと、クローンが案を出します。</div>
        ) : (
          <ul className="clone-list">{proposed.map((w) => row(w, "proposed"))}</ul>
        )}
      </section>

      <section className="clone-sec" aria-label="やりたい事">
        <h2 className="clone-h">やりたい事({decided.length})</h2>
        {decided.length === 0 ? (
          <div className="clone-empty">まだ決めた物はありません。案を「決める」と、ここに並びます。</div>
        ) : (
          WEIGHTS.map((k) => {
            const list = decided.filter((w) => w.weight === k);
            return list.length ? (
              <div key={k} className="clone-group" data-weight={k}>
                <h3 className="clone-group-h">重み {WEIGHT_LABEL[k]}</h3>
                <ul className="clone-list">{list.map((w) => row(w, "decided"))}</ul>
              </div>
            ) : null;
          })
        )}
      </section>

      <section className="clone-sec" aria-label="外した物">
        <details className="clone-fold">
          <summary className="clone-h">外した物({dropped.length})</summary>
          {dropped.length === 0 ? <div className="clone-empty">外した物はありません。</div> : <ul className="clone-list">{dropped.map((w) => row(w, "dropped"))}</ul>}
        </details>
      </section>

      <section className="clone-sec" aria-label="週のふり返り">
        <h2 className="clone-h">週のふり返り</h2>
        {state.lastReview ? (
          <div className="clone-review">
            <div className="clone-sub">{jst(state.lastReview.at)} のふり返り</div>
            {state.lastReview.summary && <p className="clone-summary">{state.lastReview.summary}</p>}
            {stats && (
              <>
                <div className="clone-rate">
                  そのまま決めた割合: この週 <strong>{pct(stats.week.asIsRate)}</strong>・これまで {pct(stats.all.asIsRate)}
                </div>
                <table className="clone-stats">
                  <thead>
                    <tr>
                      <th scope="col">数</th>
                      <th scope="col">この週</th>
                      <th scope="col">これまで</th>
                    </tr>
                  </thead>
                  <tbody>
                    {statRows.map(([label, k]) => (
                      <tr key={k}>
                        <th scope="row">{label}</th>
                        <td>{stats.week[k]}</td>
                        <td>{stats.all[k]}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div className="clone-sub">この週のクローンの費用: {usd(stats.weekUsd)}</div>
              </>
            )}
          </div>
        ) : (
          <div className="clone-empty">まだふり返りはありません。週に1回、クローンが自分の案の出し方をふり返ります。</div>
        )}
        <div className="clone-sub">次の週の回: {jst(state.nextWeeklyAt)}ごろ</div>

        <h3 className="clone-group-h">決まりの案({state.notes.proposed.length})</h3>
        {state.notes.proposed.length === 0 ? (
          <div className="clone-empty">決まりの案はありません。</div>
        ) : (
          <ul className="clone-list">
            {state.notes.proposed.map((n) => (
              <li key={n.id} className="clone-row" data-note={n.id}>
                <div className="clone-text">{n.text}</div>
                <div className="clone-reason">訳: {n.why}</div>
                <div className="clone-actions">
                  <button type="button" className="btn small primary" disabled={busy === `n${n.id}`} onClick={() => void note(n, "adopt")}>
                    採る
                  </button>
                  <button type="button" className="btn small" disabled={busy === `n${n.id}`} onClick={() => void note(n, "drop")}>
                    外す
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
        <h3 className="clone-group-h">採った決まり({state.notes.adopted.length})</h3>
        {state.notes.adopted.length === 0 ? (
          <div className="clone-empty">採った決まりはありません。採った決まりは、クローンが毎回読みます(新しい20件)。</div>
        ) : (
          <ul className="clone-list">
            {state.notes.adopted.map((n) => (
              <li key={n.id} className="clone-row" data-note={n.id}>
                <div className="clone-text">{n.text}</div>
                <div className="clone-reason">訳: {n.why}</div>
                <div className="clone-actions">
                  <button type="button" className="btn small" disabled={busy === `n${n.id}`} onClick={() => void note(n, "drop")}>
                    外す
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="clone-sec" aria-label="動いた記録">
        <h2 className="clone-h">動いた記録</h2>
        <div className="clone-sub">
          今月の費用: クローン {usd(state.spend.cloneUsd)}(受付と合わせて {usd(state.spend.usd)} / 上限 {state.spend.cap}ドル)
        </div>
        {state.runs.length === 0 ? (
          <div className="clone-empty">まだ動いていません。</div>
        ) : (
          <ul className="clone-list clone-runs">
            {state.runs.map((r) => (
              <li key={r.id} className={`clone-run-row ${r.status}`} data-run={r.id}>
                <div className="clone-row-main">
                  <time dateTime={r.startedAt}>{jst(r.startedAt)}</time>
                  <span>{KIND_LABEL[r.kind]}</span>
                  <span className="clone-tag">{r.trigger === "weekly" ? "週の回" : "ボタン"}</span>
                  <span className="clone-run-status">{STATUS_LABEL[r.status]}</span>
                  <span className="clone-cost">{usd(r.usd)}</span>
                </div>
                {r.kind === "wants" && r.summary && <div className="clone-sub">{r.summary}</div>}
                {r.error && <div className="clone-sub">{r.error}</div>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
