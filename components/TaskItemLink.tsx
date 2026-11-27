"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { categoryOrder } from "@/lib/items/model";

/**
 * タスクの画面の「もの・こと・人」の欄(#893)。タスクを、暮らしの項目に結び付ける(1つのタスクは1つの項目)。
 * 結び付くと、項目の最後に関わった日と次の日付が、このタスクから動く。
 * 選ぶ欄の中身(項目の一覧)は、押した時に読む(タスクを開くたびに読まない)
 */
type Choice = { id: number; name: string; category: string | null };

export default function TaskItemLink({ taskId }: { taskId: string }) {
  const [linked, setLinked] = useState<{ id: number; name: string } | null | undefined>(undefined);
  const [choices, setChoices] = useState<Choice[] | null>(null);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    setLinked(undefined);
    setPicking(false);
    void fetch(`/api/items/link?task=${encodeURIComponent(taskId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { item?: { id: number; name: string } | null } | null) => alive && setLinked(d ? (d.item ?? null) : null))
      .catch(() => alive && setLinked(null));
    return () => {
      alive = false;
    };
  }, [taskId]);

  const pick = async () => {
    setPicking(true);
    if (choices) return;
    const r = await fetch("/api/items?choices=1").catch(() => null);
    const d = r?.ok ? ((await r.json().catch(() => null)) as { items?: Choice[] } | null) : null;
    setChoices(d?.items ?? []);
  };
  const choose = async (v: string) => {
    const itemId = v === "" ? null : Number(v);
    const r = await fetch("/api/items/link", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ taskId, itemId }) }).catch(() => null);
    const d = r?.ok ? ((await r.json().catch(() => null)) as { item?: { id: number; name: string } | null } | null) : null;
    if (!d) return setError("結び付けられませんでした。電波を確かめてください");
    setError("");
    setLinked(d.item ?? null);
    setPicking(false);
  };

  if (linked === undefined) return null;
  const groups = new Map<string, Choice[]>();
  for (const c of [...(choices ?? [])].sort((a, b) => categoryOrder(a.category, b.category))) groups.set(c.category ?? "分類なし", [...(groups.get(c.category ?? "分類なし") ?? []), c]);
  return (
    <div className="task-item-link">
      <span className="section-heading">もの・こと・人</span>
      {picking ? (
        choices === null ? (
          <span className="task-item-wait">読み込み中…</span>
        ) : (
          <select aria-label="結び付ける項目" value={linked ? String(linked.id) : ""} onChange={(e) => void choose(e.target.value)} onBlur={() => setPicking(false)} autoFocus>
            <option value="">結び付けない</option>
            {[...groups.entries()].map(([cat, list]) => (
              <optgroup key={cat} label={cat}>
                {list.map((c) => (
                  <option key={c.id} value={String(c.id)}>
                    {c.name}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        )
      ) : linked ? (
        <span className="task-item-current">
          <Link href={`/items/${linked.id}`} className="task-item-name">
            {linked.name}
          </Link>
          <button type="button" className="link-btn" onClick={() => void pick()}>
            替える
          </button>
        </span>
      ) : (
        <button type="button" className="link-btn" onClick={() => void pick()}>
          項目を選ぶ
        </button>
      )}
      {error && (
        <span className="it-error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
