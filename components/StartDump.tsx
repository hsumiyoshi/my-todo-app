"use client";

import { useEffect, useState } from "react";
import { DUMP_MAX_LINES, dumpLines } from "@/lib/dailyStart";
import { submitQuickAdd } from "./QuickAdd";

/**
 * 今日の始めの最初の手順(#380)。まだ登録していない気がかりを、1行に1つ書き出して Inbox に入れる。
 * 振り分けは後の「Inboxを空にする」でする。ここでは書き出すことだけに集中させる
 */

/** 書きかけを端末に残す鍵(入れる前に画面を離れても、書いた分を消さない) */
const DRAFT_KEY = "start:dump-draft";

export default function StartDump({ onDone }: { onDone: (added: number, queued: number) => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    try {
      setText(localStorage.getItem(DRAFT_KEY) ?? "");
    } catch {
      // 端末に残せない時は、書きかけを残さないだけ
    }
  }, []);

  const change = (value: string) => {
    setText(value);
    setError("");
    try {
      if (value) localStorage.setItem(DRAFT_KEY, value);
      else localStorage.removeItem(DRAFT_KEY);
    } catch {}
  };

  const { lines, rest } = dumpLines(text);

  const submit = async () => {
    setBusy(true);
    let added = 0;
    let queued = 0;
    const failed: { line: string; error: string }[] = [];
    // 書いた順に入れる(Inbox で書いた順に並ぶ)
    for (const line of lines) {
      const r = await submitQuickAdd(line, "inbox");
      if (!r.ok) failed.push({ line, error: r.error });
      else if (r.added) added++;
      else queued++;
    }
    setBusy(false);
    if (failed.length) {
      // 入れられなかった行だけを残して、直してもらう(入れた行を二重に入れない)
      change(failed.map((f) => f.line).join("\n"));
      setError(`${failed.length}行を入れられませんでした: ${failed[0].error}`);
      return;
    }
    // 上限を超えた分は、入れた後に残して続けて入れてもらう
    if (rest.length) {
      change(rest.join("\n"));
      setError(`${added + queued}件を入れました。残りの${rest.length}行も入れてください`);
      return;
    }
    change("");
    onDone(added, queued);
  };

  return (
    <div className="weekly-card start-dump">
      <label className="start-dump-label" htmlFor="start-dump">
        頭にあること・気になっていることを、1行に1つ書き出します。まだ登録していない物だけでかまいません。
      </label>
      <textarea
        id="start-dump"
        rows={6}
        value={text}
        onChange={(e) => change(e.target.value)}
        placeholder={"例:\n歯医者の予約\n実家に電話する\n確定申告の書類を探す"}
        disabled={busy}
      />
      <p className="start-dump-status" role="status">
        {error ||
          (rest.length > 0
            ? `1回に入れるのは${DUMP_MAX_LINES}行までです。残りの${rest.length}行は、入れた後に続けて入れます`
            : lines.length > 0
              ? `${lines.length}件を Inbox に入れます。振り分けは後の手順でします`
              : "")}
      </p>
      <div className="weekly-actions">
        {lines.length > 0 ? (
          <>
            <button className="btn primary" onClick={() => void submit()} disabled={busy}>
              {busy ? "入れています…" : `Inbox に入れて次へ(${lines.length}件)`}
            </button>
            {/* 入れられない行が残った時に、先へ進めないまま止めない(書きかけは端末に残る) */}
            {error && !busy && (
              <button className="btn" onClick={() => onDone(0, 0)}>
                残りは入れずに次へ
              </button>
            )}
          </>
        ) : (
          <button className="btn" onClick={() => onDone(0, 0)}>
            今は無いので次へ
          </button>
        )}
      </div>
    </div>
  );
}
