"use client";

import { useState } from "react";
import { dumpLines } from "@/lib/dailyStart";

/**
 * 今日の始めの最初の手順(#380)。頭にある気がかりを、1行に1つ書き出す。
 * 1行書いて Enter で1件の札になる(#730。前は6行の箱で、人間は「書く欄が書きにくい」と書いた。夜の「今日をしめる」と同じ形)。
 * 何行かを貼り付けると、1行ずつ札になる。ここではタスクにしない。次の「仕分ける」(#390)で、登録済みと見比べてから1件ずつ決める。
 * 書いた文は端末に残る(StartView が持つ。仕分け終えた行から消える)
 */

export default function StartDump({ draft, onChange, onDone }: { draft: string; onChange: (text: string) => void; onDone: () => void }) {
  const lines = dumpLines(draft);
  const [line, setLine] = useState("");
  const add = (text: string) => {
    if (!text.trim()) return;
    onChange(draft.trim() ? `${draft}\n${text}` : text);
    setLine("");
  };
  return (
    <div className="weekly-card start-dump">
      <label className="start-dump-label" htmlFor="start-dump">
        頭にあること・気になっていることを、1つずつ書いて Enter。登録済みかどうかは気にせず書きます(次の手順で見比べます)。
      </label>
      {lines.length > 0 && (
        <div className="three-dump-chips start-dump-chips">
          {lines.map((t, i) => (
            <span key={`${t}-${i}`} className="three-dump-chip">
              {t}
              <button type="button" aria-label={`「${t}」を消す`} onClick={() => onChange(lines.filter((_, j) => j !== i).join("\n"))}>
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      <input
        id="start-dump"
        type="text"
        value={line}
        placeholder="例: 歯医者の予約"
        onChange={(e) => setLine(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            add(line);
          }
        }}
        onPaste={(e) => {
          // 何行かを貼った時は、1行ずつ札にする(1行だけなら、ふだんの貼り付け)
          const text = e.clipboardData.getData("text");
          if (!text.includes("\n")) return;
          e.preventDefault();
          add(text);
        }}
      />
      <p className="start-dump-status" role="status">
        {lines.length > 0 ? `${lines.length}件を、次の手順で1件ずつ仕分けます。まだタスクにはしません` : ""}
      </p>
      <div className="weekly-actions">
        {lines.length > 0 ? (
          <button className="btn primary" onClick={onDone}>
            仕分けへ({lines.length}件)
          </button>
        ) : (
          <button className="btn" onClick={onDone}>
            今は無いので次へ
          </button>
        )}
      </div>
    </div>
  );
}
