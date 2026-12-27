"use client";

import { useState } from "react";
import type { TidyView } from "@/lib/topicRules";
import { REFRESH_EVENT } from "./QuickAdd";
import { fetchWithTimeout, jaError, openTask, showToast } from "./taskActions";

/**
 * 報告に付いた「題名の案」と「合流した元のタスク」(#1743)。どちらも1回押すと済む。
 * 押さなければ、題名も元のタスクもそのまま。済んだ物は、サーバーが次から出さない。
 * ここで押した物は、押せない形で同じ場所に残す。行ごと消すと、下の「完了にする」が指の下へ上がり、続けて押すと報告まで閉じた(36回目のレビュー)。
 * 報告が替わったら消えるように、呼ぶ側は報告ごとに key を変える
 */
export default function ReportTidy({ taskId, title, tidy, onChanged }: { taskId: string; title: string; tidy: TidyView | null; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [renamed, setRenamed] = useState<{ idea: string; before: string } | null>(null);
  const [closedRows, setClosedRows] = useState<TidyView["merged"]>([]);
  const [error, setError] = useState("");
  const post = async (body: Record<string, unknown>) => {
    const res = await fetchWithTimeout(`/api/tasks/${taskId}/tidy`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(jaError(String(data?.error ?? res.status)));
    return data as { closed?: string[]; reopened?: string[] };
  };
  const refresh = () => {
    onChanged();
    window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
  };
  const run = async (job: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await job();
    } catch (e) {
      setError(e instanceof DOMException && e.name === "AbortError" ? "応答がありません。表示が変わらなければ、もう一度押してください" : `できませんでした: ${(e as Error).message}`);
    } finally {
      setBusy(false);
      refresh();
    }
  };
  const failed = (e: unknown) => showToast({ text: `戻せませんでした: ${(e as Error).message}`, tone: "error" });

  // 取り消すと、サーバーがまた出すので、押せる形に戻る
  const idea = tidy?.titleIdea ?? null;
  const open = tidy?.merged ?? [];
  const merged = open.length ? open : closedRows;
  if (!idea && !renamed && merged.length === 0) return null;

  const rename = () =>
    run(async () => {
      await post({ action: "title", title: idea });
      setRenamed({ idea: idea!, before: title });
      showToast({
        text: "題名を直しました",
        action: {
          label: "取り消す",
          run: () => {
            void fetchWithTimeout(`/api/tasks/${taskId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title }) })
              .then((r) => {
                if (!r.ok) throw new Error(String(r.status));
                showToast({ text: "前の題名に戻しました" });
              })
              .catch(failed)
              .finally(refresh);
          },
        },
      });
    });
  const close = () =>
    run(async () => {
      const { closed = [] } = await post({ action: "close", ids: open.map((m) => m.id) });
      setClosedRows(open);
      showToast({
        text: `合流した${closed.length}件を完了にしました`,
        action: {
          label: "取り消す",
          run: () => {
            void post({ action: "reopen", ids: closed })
              .then((r) => showToast({ text: `${r.reopened?.length ?? 0}件を元に戻しました` }))
              .catch(failed)
              .finally(refresh);
          },
        },
      });
    });

  return (
    <div className="report-tidy" role="group" aria-label="題名の案と、合流した元のタスク">
      {(idea || renamed) && (
        <div className="report-tidy-row">
          <p className="report-tidy-text">
            <span className="report-tidy-label">題名の案</span>
            {idea ?? renamed!.idea}
            {/* 窓では、今の題名がずっと上にあり、比べられない */}
            <span className="report-tidy-label">{idea ? `今の題名: ${title}` : `前の題名: ${renamed!.before}`}</span>
          </p>
          <button type="button" className="btn small report-tidy-btn" disabled={busy || !idea} onClick={() => void rename()}>
            {idea ? "この題名にする" : "✔ 直しました"}
          </button>
        </div>
      )}
      {merged.length > 0 && (
        <div className="report-tidy-row">
          <div className="report-tidy-text">
            <span className="report-tidy-label">ここへ合流した、元のタスク</span>
            <ul className="report-tidy-list">
              {merged.map((m) => (
                <li key={m.id}>
                  <button type="button" className="link-btn report-tidy-open" onClick={() => openTask(m.id, undefined, undefined, { stack: true })}>
                    #{m.seq} {m.title}
                  </button>
                </li>
              ))}
            </ul>
          </div>
          {/* 1件の時も番号を出す。下の「完了にする」(この報告を閉じる)と同じ言葉だと、取り違える */}
          <button type="button" className="btn small report-tidy-btn" disabled={busy || open.length === 0} onClick={() => void close()}>
            {open.length === 0 ? "✔ 完了にしました" : open.length === 1 ? `#${open[0].seq} を完了にする` : `${open.length}件をまとめて完了にする`}
          </button>
        </div>
      )}
      {error && (
        <p className="report-tidy-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
