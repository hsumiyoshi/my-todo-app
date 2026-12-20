"use client";

import { useCallback, useEffect, useState } from "react";
import { REFRESH_EVENT } from "./QuickAdd";
import { fetchWithTimeout, openTask, showToast } from "./taskActions";
import { useSecretaryName } from "./secretaryName";
import { holdElementUnderFinger } from "./holdRow";
import { emptyHeld, holdApplied, holdSkipped, shownBuckets, type ShownBucket, type TriageHeld } from "./triageHold";

/**
 * 日付なしの仕分けの下書き(#1485)。ホームの「日付なし」の欄の頭に出す。
 * 秘書が朝に1回、日付なしの人間のタスクの行き先と訳を下書きする。人間は行き先ごとに「このとおり」を1回押す。
 * 違う物だけ、行の「外す」で日付なしに残す。人間は「一個一個みていって判断できる量じゃなくなってきた」と書き、A を選んだ(質問655)。
 * 頭の1行(行き先ごとの数)だけを出し、押すと開く。開けたかは端末に覚える。
 * 「このとおり」は、画面が見せた下書きの番号を送り、その分だけに当てる(35回目)。
 * 当てた箱と外した行は、欄を閉じるまで同じ場所に押せない形で残す。次の箱のボタンが指の下に来ないようにする(35回目。components/triageHold.ts)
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

type Sent = { view?: View; applied?: number; failed?: number; gone?: number; error?: string };
async function send(body: unknown): Promise<Sent | null> {
  try {
    const r = await fetchWithTimeout("/api/triage", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = (await r.json().catch(() => null)) as Sent | null;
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
  const [held, setHeld] = useState<TriageHeld<Item>>(emptyHeld);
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
  const shown = shownBuckets(view.buckets, held);
  const toggle = () => {
    // 閉じると、押した後に残した箱と行を片付ける(開き直すと、今の下書きだけが出る)
    setHeld(emptyHeld<Item>());
    setOpen((v) => {
      try {
        localStorage.setItem(OPEN_KEY, v ? "0" : "1");
      } catch {
        // 覚えられなくても開け閉めできる
      }
      return !v;
    });
  };
  const after = (data: Sent | null, text: string) => {
    if (!data) return;
    if (data.view) setView(data.view);
    showToast({ text });
    window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
  };
  const apply = async (b: ShownBucket<Item>, button: Element) => {
    if (busy || b.live.length === 0) return;
    setBusy(b.dest);
    // 今週へ当てると上の欄に行が増える。押したボタン(「当てました」に変わる)を押した高さに残す
    const hold = holdElementUnderFinger(button);
    const data = await send({ apply: b.dest, drafts: b.live.map((it) => it.draftId) });
    setBusy(null);
    hold.settle();
    if (!data) return;
    const note = `${data.applied ?? 0}件に当てました`;
    setHeld((h) => holdApplied(h, b, note));
    const extra = [data.failed ? `${data.failed}件は当てられませんでした` : null, data.gone ? `${data.gone}件は、もう下書きにありません` : null].filter(Boolean).join("・");
    after(data, `${b.label}: ${note}${extra ? `(${extra})` : ""}`);
  };
  const skip = async (b: ShownBucket<Item>, it: Item, button: Element) => {
    if (busy) return;
    setBusy(it.taskId);
    const hold = holdElementUnderFinger(button);
    const data = await send({ skip: it.taskId });
    setBusy(null);
    hold.settle();
    if (!data) return;
    setHeld((h) => holdSkipped(h, b, it));
    after(data, `#${it.seq} は下書きから外し、日付なしに残しました`);
  };
  const run = async () => {
    if (busy) return;
    setBusy("run");
    const data = await send({ run: true });
    setBusy(null);
    if (data) showToast({ text: `${name}が下書きを作り始めました。少しして開き直すと出ます` });
  };
  if (total === 0 && shown.length === 0) {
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
          {shown.map((b) => (
            // 当てる前と後で同じ箱(同じ key)にする。押したボタンが同じ物のまま「当てました」に変わり、指の下に残る
            <div key={b.done === null && shown.some((x) => x.dest === b.dest && x.done !== null) ? `${b.dest}-more` : b.dest} className={`triage-bucket d-${b.dest}${b.done ? " done" : ""}`} data-dest={b.dest}>
              <div className="triage-bucket-head">
                <span className={`triage-chip d-${b.dest}`}>{b.label}</span>
                {/* 数の幅を当てる前と同じにする(「当てました」の一言は下の行に出す。ボタンが横へずれない) */}
                <b>{b.done !== null ? b.rows.filter((r) => r.held === "applied").length : b.live.length}件</b>
                <button type="button" className="btn small primary triage-apply" disabled={busy !== null || b.live.length === 0} onClick={(e) => void apply(b, e.currentTarget)}>
                  {b.done ? "当てました" : "このとおり"}
                </button>
              </div>
              <p className="triage-action">{b.done ?? b.action}</p>
              <ul className="triage-items">
                {b.rows.map(({ item: it, held: h }) => (
                  <li key={it.draftId} className={`triage-item${h ? ` held ${h}` : ""}`}>
                    <button type="button" className="triage-item-title" onClick={() => openTask(it.taskId)}>
                      {it.seq !== null && <span className="task-id">#{it.seq}</span>} {it.title}
                    </button>
                    <button type="button" className="link-btn triage-skip" disabled={busy !== null || h !== null} onClick={(e) => void skip(b, it, e.currentTarget)}>
                      {h === "applied" ? "当てた" : h === "skipped" ? "外しました" : "外す"}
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
