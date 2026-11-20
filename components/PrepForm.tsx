"use client";

import { useState } from "react";
import { REFRESH_EVENT } from "./QuickAdd";
import { fetchWithTimeout, jaError, showToast } from "./taskActions";
import { aiOptionLabel, useAiSessions } from "./useAiSessions";

/**
 * 先に下調べを頼む欄(#458)。頼む AI を選び、頼みたいことを書き添える。
 * タスクの詳細と、AI 画面の「予定日待ち」の行で使う(押した時に担当の AI を選べなかった)
 */
export default function PrepForm({
  taskId,
  defaultAi,
  movesToMe,
  hasDate = true,
  onDone,
  onCancel,
}: {
  taskId: string;
  /** 最初に選んでおく AI。空文字は「AI(どれでも)」 */
  defaultAi: string;
  /** 元のタスクが AI 担当で、頼むと自分の担当に移るか(説明の文に使う) */
  movesToMe: boolean;
  /** 元のタスクに予定日があるか。無い時は「予定日は作業日として残る」と書かない(#790。日付の無いタスクにも頼める) */
  hasDate?: boolean;
  onDone: () => void;
  onCancel: () => void;
}) {
  const { sessions, others } = useAiSessions();
  const [ai, setAi] = useState(defaultAi);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  // 選んでいる AI が一覧に無ければ(呼び名を外した等)、先頭に足して選べるままにする
  const named = ai && !sessions.includes(ai) && !others.includes(ai) ? [ai, ...sessions] : sessions;

  const send = async () => {
    if (busy) return;
    setBusy(true);
    setNotice("");
    try {
      const res = await fetchWithTimeout(`/api/tasks/${taskId}/prep`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note, assigneeId: ai }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setNotice(jaError(data.error ?? `HTTP ${res.status}`));
        return;
      }
      const who = data.child.assigneeId ? aiOptionLabel(data.child.assigneeId) : "AI";
      showToast({ id: "prep", text: `下調べを #${data.child.seq} として${who}に頼みました` });
      window.dispatchEvent(new Event(REFRESH_EVENT));
      onDone();
    } catch {
      setNotice("送れませんでした。電波の良い所でもう一度押してください");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="prep-ask">
      <select value={ai} onChange={(e) => setAi(e.target.value)} aria-label="下調べを頼む AI">
        <option value="">AI(どれでも)</option>
        {named.map((id) => (
          <option key={id} value={id}>
            {aiOptionLabel(id)}
          </option>
        ))}
        {others.length > 0 && (
          <optgroup label="ほかのAI(呼び名なし)">
            {others.map((id) => (
              <option key={id} value={id}>
                {aiOptionLabel(id)}
              </option>
            ))}
          </optgroup>
        )}
      </select>
      <textarea
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder="何を調べてほしいか(空でもよい)"
        rows={2}
        aria-label="下調べで頼みたいこと"
      />
      <div className="prep-ask-actions">
        <button type="button" className="btn primary" disabled={busy} onClick={send}>
          AI に頼む
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          やめる
        </button>
      </div>
      <p className="prep-hint">
        AI 担当・予定日なしの子タスクを作ります。
        {hasDate
          ? `${movesToMe ? "このタスクは自分の担当に移し、" : ""}予定日は自分の作業日として残ります`
          : movesToMe
            ? "このタスクは自分の担当に移します"
            : ""}
      </p>
      {notice && (
        <div className="question-notice" role="status">
          {notice}
        </div>
      )}
    </div>
  );
}
