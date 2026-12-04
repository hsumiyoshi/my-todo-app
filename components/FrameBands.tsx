"use client";

import { useEffect, useMemo, useState } from "react";
import { REFRESH_EVENT } from "./QuickAdd";
import { FRAME_COLORS } from "./FrameCard";
import { clockLabel } from "@/lib/frameNow";
import { bandNameRoom, bandsOn, type DayBand, type FrameSettings } from "@/lib/frameRules";

/**
 * テーマの枠の設定を読む(#640 の段2)。タイムラインの帯に使う。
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
 * 帯の名前を出す、欄の右の細い列の幅(#1095。globals.css の --band-gap)。帯がある日は、予定をこの手前までにする。
 * 前は名前を帯の右上に出していて、そこに予定を置くと名前が隠れ、何のテーマの時間か分からなかった(色では覚えていない)
 */
export const BAND_NAME_GAP = "var(--band-gap)";

/** その日に、テーマの枠の帯があるか。予定の幅を決めるのに使う */
export const hasBandsOn = (settings: FrameSettings | null, date: string) => !!settings && bandsOn(settings, dayOf(date)).length > 0;

/**
 * 1日ぶんの枠の帯(#640 の段2)。時刻の軸のある欄(日のタイムライン・週の1日の列)の中に、予定の後ろへ敷く。
 * 帯は目安なので、押せない(下の欄の「押して足す」「掴んで置く」を邪魔しない)
 * 名前は、帯の右の細い列に縦書きで出す。予定はその手前までにするので、予定を置いても名前は隠れない(#1095)
 */
export default function FrameBands({ settings, date, pxPerMin, startHour = 0 }: { settings: FrameSettings | null; date: string; pxPerMin: number; startHour?: number }) {
  const bands = useMemo<DayBand[]>(() => (settings ? bandsOn(settings, dayOf(date)) : []), [settings, date]);
  if (bands.length === 0) return null;
  return (
    <>
      {bands.map((b, i) => (
        <div
          key={b.slotId}
          className={`frame-band frame-c${b.order % FRAME_COLORS}`}
          data-cat={b.categoryId}
          style={{ top: (b.startMin - startHour * 60) * pxPerMin, height: (b.endMin - b.startMin) * pxPerMin }}
          role="note"
          aria-label={`${b.name}の枠 ${clockLabel(b.startMin)}〜${clockLabel(b.endMin)}`}
        >
          <span className="frame-band-name" style={{ maxHeight: bandNameRoom(bands, i) * pxPerMin - 6 }}>
            {b.name}
          </span>
        </div>
      ))}
    </>
  );
}
