"use client";

import { dumpLines } from "@/lib/dailyStart";

/**
 * 今日の始めの最初の手順(#380)。頭にある気がかりを、1行に1つ書き出す。
 * ここではタスクにしない。次の「仕分ける」(#390)で、登録済みと見比べてから1件ずつ決める。
 * 書いた文は端末に残る(StartView が持つ。仕分け終えた行から消える)
 */

export default function StartDump({ draft, onChange, onDone }: { draft: string; onChange: (text: string) => void; onDone: () => void }) {
  const lines = dumpLines(draft);
  return (
    <div className="weekly-card start-dump">
      <label className="start-dump-label" htmlFor="start-dump">
        頭にあること・気になっていることを、1行に1つ書き出します。登録済みかどうかは気にせず書きます(次の手順で見比べます)。
      </label>
      <textarea
        id="start-dump"
        rows={6}
        value={draft}
        onChange={(e) => onChange(e.target.value)}
        placeholder={"例:\n歯医者の予約\n実家に電話する\n確定申告"}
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
