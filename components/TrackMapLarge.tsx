"use client";

import { useEffect, useRef } from "react";
import "leaflet/dist/leaflet.css";
import { splitLine, type Stay } from "@/lib/lifelog/trackMap";

/**
 * 記録庫の線の地図を、画面いっぱいに開く(#442)。指でずらし、つまんで拡大・縮小でき、近づくと駅や店の名前が読める。
 * 人間は「地図をスクロールしたり拡大縮小したり、施設名をみたりしたい」と頼んだ。小さな地図は今までどおり画像を並べて描き、
 * ずらす・縮尺を変える仕組みは Leaflet に任せる。Leaflet はこの地図を開いた時だけ読む
 * 線は小さな地図と同じ点(位置ずれの点を除き、計測した時刻の古い順)を結ぶ。点の無い間(#470)は点線にする
 */

/** 拡大の上限。OpenStreetMap の地図画像は 19 まで */
const MAX_ZOOM = 19;

export default function TrackMapLarge({
  points,
  stays,
  gaps,
  onClose,
}: {
  points: { lat: number; lon: number }[];
  stays: Stay[];
  /** 点の無い間の後の点の番号(#470) */
  gaps: Set<number>;
  onClose: () => void;
}) {
  const el = useRef<HTMLDivElement>(null);
  // 開いた時の点で1回だけ地図を作る(親が描き直すたびに地図を作り直すと、ずらした位置と縮尺が戻る)
  const data = useRef({ points, stays, gaps });

  const close = useRef(onClose);
  close.current = onClose;

  // 開いている間は、後ろの画面をずらさない。Esc でも閉じる
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close.current();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  useEffect(() => {
    let map: import("leaflet").Map | null = null;
    let gone = false;
    void import("leaflet").then((L) => {
      if (gone || !el.current) return;
      map = L.map(el.current, { zoomControl: true, attributionControl: true });
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: MAX_ZOOM,
        // 小さな地図と同じく、OpenStreetMap にはこのアプリの所在だけを渡す
        referrerPolicy: "strict-origin",
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>',
      }).addTo(map);
      const line = data.current.points.map((p) => [p.lat, p.lon] as [number, number]);
      if (line.length > 1) {
        L.polyline(line, { className: "lifelog-map-halo", interactive: false }).addTo(map);
        const parts = splitLine(line.length, data.current.gaps);
        for (const [a, b] of parts.solid) L.polyline(line.slice(a, b + 1), { className: "lifelog-map-line", interactive: false }).addTo(map);
        for (const [a, b] of parts.dashed) L.polyline(line.slice(a, b + 1), { className: "lifelog-map-gap", interactive: false }).addTo(map);
      }
      const first = line[0];
      const last = line[line.length - 1];
      if (first && line.length > 1) L.circleMarker(first, { className: "lifelog-map-start", radius: 6, interactive: false }).addTo(map);
      if (last) L.circleMarker(last, { className: "lifelog-map-end", radius: 7, interactive: false }).addTo(map);
      // 長くいた所の番号(小さな地図・下の一覧と同じ番号)
      data.current.stays.forEach((s, k) => {
        const at = line[s.from];
        if (!at) return;
        L.marker(at, {
          interactive: false,
          icon: L.divIcon({ className: "lifelog-big-stay", html: String(k + 1), iconSize: [22, 22] }),
        }).addTo(map!);
      });
      if (line.length > 1) map.fitBounds(L.latLngBounds(line), { padding: [32, 32], maxZoom: 17 });
      else if (first) map.setView(first, 16);
    });
    return () => {
      gone = true;
      map?.remove();
    };
  }, []);

  return (
    <div className="lifelog-big" role="dialog" aria-modal="true" aria-label="線の地図(大きく開いた)">
      <div className="lifelog-big-head">
        <span>指でずらし、つまんで拡大・縮小できます</span>
        <button type="button" className="btn small" onClick={onClose} autoFocus>
          閉じる
        </button>
      </div>
      <div ref={el} className="lifelog-big-map" />
    </div>
  );
}
