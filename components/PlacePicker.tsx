"use client";

import { useEffect, useRef, useState } from "react";
import "leaflet/dist/leaflet.css";
import type { LifelogPlace } from "@/lib/lifelog/model";

/**
 * 地図を押して、名札(#448)の場所を選ぶ。画面いっぱいに開き、ずらす・拡大縮小は Leaflet に任せる。
 * 付けた名札は円で出す。地図の真ん中は最後の位置の点(無ければ東京駅)
 */

const FALLBACK = { lat: 35.6812, lon: 139.7671 };
const RADII = [50, 100, 150, 200, 300, 500, 1000];

export default function PlacePicker({
  center,
  places,
  suggestName,
  onSave,
  onClose,
}: {
  center: { lat: number; lon: number } | null;
  places: LifelogPlace[];
  suggestName: string;
  onSave: (p: LifelogPlace) => void;
  onClose: () => void;
}) {
  const el = useRef<HTMLDivElement>(null);
  const [picked, setPicked] = useState<{ lat: number; lon: number } | null>(null);
  const [name, setName] = useState(suggestName);
  const [radius, setRadius] = useState(150);
  // 開いた時の値で1回だけ地図を作る
  const init = useRef({ center, places });
  const circle = useRef<import("leaflet").Circle | null>(null);
  const leaflet = useRef<{
    L: typeof import("leaflet");
    map: import("leaflet").Map;
  } | null>(null);

  const close = useRef(onClose);
  close.current = onClose;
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
      const c = init.current.center ?? FALLBACK;
      map = L.map(el.current, {
        zoomControl: true,
        attributionControl: true,
      }).setView([c.lat, c.lon], init.current.center ? 16 : 12);
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        // 記録庫の地図と同じく、OpenStreetMap にはこのアプリの所在だけを渡す
        referrerPolicy: "strict-origin",
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>',
      }).addTo(map);
      for (const p of init.current.places) {
        L.circle([p.lat, p.lon], {
          radius: p.radiusM,
          className: "lifelog-place-circle",
          interactive: false,
        }).addTo(map);
      }
      map.on("click", (e: import("leaflet").LeafletMouseEvent) => setPicked({ lat: e.latlng.lat, lon: e.latlng.lng }));
      leaflet.current = { L, map };
    });
    return () => {
      gone = true;
      leaflet.current = null;
      map?.remove();
    };
  }, []);

  // 選んだ場所と半径を、円で見せる
  useEffect(() => {
    const lf = leaflet.current;
    if (!lf || !picked) return;
    circle.current?.remove();
    circle.current = lf.L.circle([picked.lat, picked.lon], {
      radius,
      className: "lifelog-place-pick",
      interactive: false,
    }).addTo(lf.map);
  }, [picked, radius]);

  return (
    <div className="lifelog-big" role="dialog" aria-modal="true" aria-label="名札の場所を選ぶ">
      <div className="lifelog-big-head">
        <span>地図を押して、名札の場所を選んでください</span>
        <button type="button" className="btn small" onClick={onClose} autoFocus>
          閉じる
        </button>
      </div>
      <div ref={el} className="lifelog-big-map" />
      <form
        className="lifelog-big-foot"
        onSubmit={(e) => {
          e.preventDefault();
          if (picked && name.trim())
            onSave({
              name: name.trim(),
              lat: picked.lat,
              lon: picked.lon,
              radiusM: radius,
            });
        }}
      >
        <input
          value={name}
          maxLength={20}
          placeholder="名札(家・会社など)"
          aria-label="名札の名前"
          onChange={(e) => setName(e.target.value)}
        />
        <select value={radius} aria-label="名札の半径" onChange={(e) => setRadius(Number(e.target.value))}>
          {RADII.map((r) => (
            <option key={r} value={r}>
              半径 {r}m
            </option>
          ))}
        </select>
        <button type="submit" className="btn small primary" disabled={!picked || !name.trim()}>
          ここに付ける
        </button>
      </form>
    </div>
  );
}
