"use client";

import { RELATION_HINTS, RELATIONS, relationOf, type ItemView } from "@/lib/items/model";

/**
 * もの・こと・人(#893)の関わり方(#1092)の部品。一覧のカードと、項目の画面で使う
 */

/** 印の色の分け方。画面の確かめ(check:css)が使い道を数えられるよう、名前をそのまま書く */
const REL_CLASS = { daily: "it-rel rel-daily", interval: "it-rel rel-interval", dates: "it-rel rel-dates", asNeeded: "it-rel rel-as-needed" } as const;

/** 関わり方の印(#1092)。毎日関わる・1か月ごとに確かめる・日付が来たら・必要な時だけ。決めていない物は、間と日付から読む */
export function RelationBadge({ it }: { it: Pick<ItemView, "relation" | "intervalDays" | "dates"> }) {
  const rel = relationOf(it);
  if (!rel) return null;
  return (
    <span className={REL_CLASS[rel.key]} title={RELATION_HINTS[rel.key]}>
      {rel.label}
    </span>
  );
}

/** 関わり方を選ぶ欄。項目の画面の「直す」でも使う */
export function RelationSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <label className="it-field">
      <span>関わり方</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">決めない(間と日付から読む)</option>
        {(Object.keys(RELATIONS) as (keyof typeof RELATIONS)[]).map((k) => (
          <option key={k} value={k}>
            {RELATIONS[k]}: {RELATION_HINTS[k]}
          </option>
        ))}
      </select>
    </label>
  );
}
