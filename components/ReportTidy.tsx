"use client";

import { useState } from "react";
import type { TidyView } from "@/lib/topicRules";
import { REFRESH_EVENT } from "./QuickAdd";
import { fetchWithTimeout, jaError, openTask, showToast } from "./taskActions";

/**
 * 報告に付いた「題名の案」と「合流した元のタスク」(#1743)。どちらも1回押すと済む。
 * 押さなければ、題名も元のタスクもそのまま。済んだ物は、サーバーが次から出さない
 */
export default function ReportTidy({ taskId, title, tidy, onChanged }: { taskId: string; title: string; tidy: TidyView; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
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

  const rename = () =>
    run(async () => {
      await post({ action: "title", title: tidy.titleIdea });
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
      const { closed = [] } = await post({ action: "close", ids: tidy.merged.map((m) => m.id) });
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
      {tidy.titleIdea && (
        <div className="report-tidy-row">
          <p className="report-tidy-text">
            <span className="report-tidy-label">題名の案</span>
            {tidy.titleIdea}
          </p>
          <button type="button" className="btn small report-tidy-btn" disabled={busy} onClick={() => void rename()}>
            この題名にする
          </button>
        </div>
      )}
      {tidy.merged.length > 0 && (
        <div className="report-tidy-row">
          <div className="report-tidy-text">
            <span className="report-tidy-label">ここへ合流した、元のタスク</span>
            <ul className="report-tidy-list">
              {tidy.merged.map((m) => (
                <li key={m.id}>
                  <button type="button" className="link-btn report-tidy-open" onClick={() => openTask(m.id, undefined, undefined, { stack: true })}>
                    #{m.seq} {m.title}
                  </button>
                </li>
              ))}
            </ul>
          </div>
          <button type="button" className="btn small report-tidy-btn" disabled={busy} onClick={() => void close()}>
            {tidy.merged.length === 1 ? "完了にする" : `${tidy.merged.length}件をまとめて完了にする`}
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
