"use client";

import { useCallback, useEffect, useState } from "react";
import { REFRESH_EVENT } from "./QuickAdd";
import { fetchWithTimeout, openTask, showToast } from "./taskActions";
import { useSecretaryName } from "./secretaryName";

/**
 * 日付なしの仕分けの下書き(#1485)。ホームの「日付なし」の欄の頭に出す。
 * 秘書が朝に1回、日付なしの人間のタスクの行き先と訳を下書きする。人間は行き先ごとに「このとおり」を1回押す。
 * 違う物だけ、行の「外す」で日付なしに残す。人間は「一個一個みていって判断できる量じゃなくなってきた」と書き、A を選んだ(質問655)。
 * 頭の1行(行き先ごとの数)だけを出し、押すと開く。開けたかは端末に覚える
 */

type Dest = "week" | "later" | "ai" | "drop";
interface Item {
  draftId: number;
  taskId: string;
  seq: number | null;
  title: string;
  theme: string | null;
  idleDays: number;
  why: string;
}
interface View {
  buckets: { dest: Dest; label: string; action: string; items: Item[] }[];
  waiting: number;
  draftedAt: string | null;
}

const OPEN_KEY = "todo:triage:open";
const SHORT: Record<Dest, string> = { week: "今週", later: "いつか", ai: "AI", drop: "やめる候補" };

async function send(body: unknown): Promise<{ view?: View; applied?: number; failed?: number; error?: string } | null> {
  try {
    const r = await fetchWithTimeout("/api/triage", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = (await r.json().catch(() => null)) as { view?: View; applied?: number; failed?: number; error?: string } | null;
    if (!r.ok) {
      showToast({ text: data?.error ?? "仕分けを当てられませんでした", tone: "error" });
      return null;
    }
    return data;
  } catch {
    showToast({ text: "つながらないため、仕分けを当てられませんでした。つながってから、もう一度押してください", tone: "error" });
    return null;
  }
}

export default function TriagePanel() {
  const name = useSecretaryName();
  const [view, setView] = useState<View | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    try {
      setOpen(localStorage.getItem(OPEN_KEY) === "1");
    } catch {
      // 覚えられない時は、閉じたまま
    }
  }, []);
  const load = useCallback(async () => {
    try {
      const r = await fetchWithTimeout("/api/triage");
      if (r.ok) setView((await r.json()) as View);
    } catch {
      // つながらない時は、前に読んだ物のまま
    }
  }, []);
  useEffect(() => {
    void load();
    window.addEventListener(REFRESH_EVENT, load);
    return () => window.removeEventListener(REFRESH_EVENT, load);
  }, [load]);
  if (!view) return null;
  const total = view.buckets.reduce((n, b) => n + b.items.length, 0);
  const toggle = () =>
    setOpen((v) => {
      try {
        localStorage.setItem(OPEN_KEY, v ? "0" : "1");
      } catch {
        // 覚えられなくても開け閉めできる
      }
      return !v;
    });
  const after = (data: Awaited<ReturnType<typeof send>>, text: string) => {
    if (!data) return;
    if (data.view) setView(data.view);
    showToast({ text });
    window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
  };
  const apply = async (dest: Dest, label: string) => {
    if (busy) return;
    setBusy(dest);
    const data = await send({ apply: dest });
    setBusy(null);
    after(data, `${label}: ${data?.applied ?? 0}件に当てました${data?.failed ? `(${data.failed}件は当てられませんでした)` : ""}`);
  };
  const skip = async (it: Item) => {
    if (busy) return;
    setBusy(it.taskId);
    const data = await send({ skip: it.taskId });
    setBusy(null);
    after(data, `#${it.seq} は下書きから外し、日付なしに残しました`);
  };
  const run = async () => {
    if (busy) return;
    setBusy("run");
    const data = await send({ run: true });
    setBusy(null);
    if (data) showToast({ text: `${name}が下書きを作り始めました。少しして開き直すと出ます` });
  };
  if (total === 0) {
    // 下書きが無く、待つ物も無い時は何も出さない。待つ物があれば、作る入口だけ出す
    if (view.waiting === 0) return null;
    return (
      <div className="triage-panel empty">
        <span className="triage-title">仕分けの下書き</span>
        <span className="triage-note">日付なしの{view.waiting}件は、まだ下書きがありません。{name}が朝に作ります</span>
        <button type="button" className="link-btn" disabled={busy === "run"} onClick={() => void run()}>
          今すぐ作る
        </button>
      </div>
    );
  }
  return (
    <section className="triage-panel" aria-label="仕分けの下書き">
      <button type="button" className="triage-head" aria-expanded={open} onClick={toggle}>
        <span aria-hidden>{open ? "▾" : "▸"}</span>
        <span className="triage-title">仕分けの下書き({name})</span>
        <span className="triage-sum">
          {view.buckets.map((b) => (
            <span key={b.dest} className={`triage-chip d-${b.dest}`}>
              {SHORT[b.dest]} {b.items.length}
            </span>
          ))}
        </span>
      </button>
      {open && (
        <div className="triage-body">
          {view.buckets.map((b) => (
            <div key={b.dest} className={`triage-bucket d-${b.dest}`} data-dest={b.dest}>
              <div className="triage-bucket-head">
                <span className={`triage-chip d-${b.dest}`}>{b.label}</span>
                <b>{b.items.length}件</b>
                <button type="button" className="btn small primary triage-apply" disabled={busy !== null} onClick={() => void apply(b.dest, b.label)}>
                  このとおり
                </button>
              </div>
              <p className="triage-action">{b.action}</p>
              <ul className="triage-items">
                {b.items.map((it) => (
                  <li key={it.draftId} className="triage-item">
                    <button type="button" className="triage-item-title" onClick={() => openTask(it.taskId)}>
                      {it.seq !== null && <span className="task-id">#{it.seq}</span>} {it.title}
                    </button>
                    <button type="button" className="link-btn triage-skip" disabled={busy !== null} onClick={() => void skip(it)}>
                      外す
                    </button>
                    <span className="triage-why">
                      {it.theme && <span className="chip today-theme">{it.theme}</span>} {it.why || "(訳なし)"}・{it.idleDays}日動いていない
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {view.waiting > 0 && (
            <p className="triage-note">
              まだ下書きの無い物が{view.waiting}件あります。{" "}
              <button type="button" className="link-btn" disabled={busy === "run"} onClick={() => void run()}>
                今すぐ作る
              </button>
            </p>
          )}
        </div>
      )}
    </section>
  );
}
