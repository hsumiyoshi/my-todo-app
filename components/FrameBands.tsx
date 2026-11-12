"use client";

import { useEffect, useMemo, useState } from "react";
import { REFRESH_EVENT } from "./QuickAdd";
import { FRAME_COLORS } from "./FrameCard";
import { clockLabel } from "@/lib/frameNow";
import { bandsOn, type DayBand, type FrameSettings } from "@/lib/frameRules";

/**
 * カテゴリの枠の設定を読む(#640 の段2)。タイムラインの帯に使う。
 * 読めない時は null のまま(帯を出さないだけで、タイムラインは使える)
 */
export function useFrameSettings(): FrameSettings | null {
  const [settings, setSettings] = useState<FrameSettings | null>(null);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch("/api/frames?only=settings");
        if (!res.ok) return;
        const body = (await res.json()) as { settings?: FrameSettings };
        if (alive && body.settings) setSettings(body.settings);
      } catch {
        // 帯は目安。読めなくても、予定は置ける
      }
    };
    void load();
    window.addEventListener(REFRESH_EVENT, load);
    return () => {
      alive = false;
      window.removeEventListener(REFRESH_EVENT, load);
    };
  }, []);
  return settings;
}

/** 日付(YYYY-MM-DD)の曜日。0=日〜6=土 */
const dayOf = (date: string) => new Date(`${date}T00:00:00`).getDay();

/**
 * 1日ぶんの枠の帯(#640 の段2)。時刻の軸のある欄(日のタイムライン・週の1日の列)の中に、予定の後ろへ敷く。
 * 帯は目安なので、押せない(下の欄の「押して足す」「掴んで置く」を邪魔しない)
 */
export default function FrameBands({ settings, date, pxPerMin, startHour = 0 }: { settings: FrameSettings | null; date: string; pxPerMin: number; startHour?: number }) {
  const bands = useMemo<DayBand[]>(() => (settings ? bandsOn(settings, dayOf(date)) : []), [settings, date]);
  if (bands.length === 0) return null;
  return (
    <>
      {bands.map((b) => (
        <div
          key={b.slotId}
          className={`frame-band frame-c${b.order % FRAME_COLORS}`}
          data-cat={b.categoryId}
          style={{ top: (b.startMin - startHour * 60) * pxPerMin, height: (b.endMin - b.startMin) * pxPerMin }}
          role="note"
          aria-label={`${b.name}の枠 ${clockLabel(b.startMin)}〜${clockLabel(b.endMin)}`}
        >
          <span className="frame-band-name">{b.name}</span>
        </div>
      ))}
    </>
  );
}
