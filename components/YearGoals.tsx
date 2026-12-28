"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { showToast } from "./taskActions";
import type { Goal } from "@/lib/todayThree";

/**
 * 今年の目標(#730 の段3)。テーマごとに1行。年に1回(1月など)書き、年の途中で書き直してよい。
 * ホームの「今週の目標」のカードの下に、いつも出る(#1776。前は、週の始めに選ぶ今週の目標の、候補の元だった)。ライフプランの画面に置く
 */
export default function YearGoals() {
  const year = String(new Date().getFullYear());
  const [themes, setThemes] = useState<{ id: string; name: string }[] | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState<Record<string, string>>({});
  const load = useCallback(async () => {
    const r = await fetch(`/api/three/goals?kind=year&period=${year}`).catch(() => null);
    if (!r?.ok) return;
    const d = (await r.json()) as { goals: Goal[]; themes: { id: string; name: string }[] };
    const map = Object.fromEntries(d.goals.map((g) => [g.category, g.text]));
    setThemes(d.themes);
    setSaved(map);
    setDraft(map);
  }, [year]);
  useEffect(() => {
    void load();
  }, [load]);
  const save = async (category: string) => {
    const text = (draft[category] ?? "").trim();
    if (text === (saved[category] ?? "")) return;
    const r = await fetch("/api/three/goals", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "year", period: year, category, text }),
    });
    if (!r.ok) {
      showToast({ text: ((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? "残せませんでした", tone: "error" });
      return;
    }
    setSaved((cur) => ({ ...cur, [category]: text }));
    showToast({ text: text ? "今年の目標を残しました" : "今年の目標を消しました" });
  };
  if (!themes) return null;
  return (
    <section className="lp-card year-goals" aria-label={`${year}年の目標`}>
      <h2 className="lp-h2">{year}年の目標</h2>
      <p className="lp-hint">テーマごとに1行。ホームの「今週の目標」の下に、いつも出ます。テーマは<Link href="/frames">テーマの設定</Link>で変えます。</p>
      {themes.map((t) => (
        <label key={t.id} className="year-goal-row">
          <span className="year-goal-name">{t.name}</span>
          <input
            type="text"
            maxLength={100}
            value={draft[t.id] ?? ""}
            placeholder="例: 展示会で動く試作を見せる"
            aria-label={`${t.name}の今年の目標`}
            onChange={(e) => setDraft((cur) => ({ ...cur, [t.id]: e.target.value }))}
            onBlur={() => void save(t.id)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) (e.target as HTMLInputElement).blur();
            }}
          />
        </label>
      ))}
    </section>
  );
}
