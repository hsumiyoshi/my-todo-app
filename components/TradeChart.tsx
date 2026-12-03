"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { chartRange, jstShort, money } from "./tradeFormat";
import type { EquityPoint } from "@/lib/trade/model";

/**
 * 有効証拠金の推移(#892)。1本の線(有効証拠金)と、残高の細い線、横に引く線(全体の損の線・1日の損の線・目標)。
 * 横の線には、線の右に名前を書く(色だけで見分けさせない)。指やマウスを置くと、その時刻の値を出す。
 * 幅は置き場所の実の幅に合わせる(縮めて描くと、スマホで線の名前が 5px ほどになり読めない)
 */
const H = 220;
const PAD = { l: 8, r: 92, t: 10, b: 22 };

export interface Floor {
  label: string;
  value: number | null | undefined;
  tone: "danger" | "warn" | "good";
}

export default function TradeChart({ points, floors }: { points: EquityPoint[]; floors: Floor[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const [W, setW] = useState(720);
  const box = useRef<HTMLElement>(null);
  const drawn = points.length > 0;
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const fit = () => setW(Math.max(280, Math.round(el.clientWidth)));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [drawn]);
  const range = useMemo(() => chartRange(points, floors.map((f) => f.value)), [points, floors]);
  // 点の横の位置と線の形は、点・幅・範囲が変わった時だけ作る(#1072。指を動かすたびに作り直さない)
  const geo = useMemo(() => {
    if (!points.length || !range) return { xs: [] as number[], equity: "", balance: "" };
    const t0 = Date.parse(points[0].at);
    const span = Math.max(1, Date.parse(points[points.length - 1].at) - t0);
    const xs = points.map((p) => PAD.l + ((Date.parse(p.at) - t0) / span) * (W - PAD.l - PAD.r));
    const yy = (v: number) => PAD.t + (1 - (v - range.min) / (range.max - range.min)) * (H - PAD.t - PAD.b);
    const path = (key: "equity" | "balance") => points.map((p, i) => `${i ? "L" : "M"}${xs[i].toFixed(1)},${yy(p[key]).toFixed(1)}`).join("");
    return { xs, equity: path("equity"), balance: path("balance") };
  }, [points, range, W]);
  if (!points.length || !range) return <p className="tr-empty">まだ線を引く記録がありません</p>;
  const y = (v: number) => PAD.t + (1 - (v - range.min) / (range.max - range.min)) * (H - PAD.t - PAD.b);
  const xs = geo.xs;
  const hp = hover !== null ? points[hover] : null;
  const hx = hover !== null ? xs[hover] : 0;
  // 指に近い点を、2分探索で探す(点は時刻の順に並んでいる)
  const pick = (clientX: number, rect: DOMRect) => {
    const vx = ((clientX - rect.left) / rect.width) * W;
    let lo = 0;
    let hi = xs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (xs[mid] < vx) lo = mid + 1;
      else hi = mid;
    }
    const best = lo > 0 && Math.abs(xs[lo - 1] - vx) <= Math.abs(xs[lo] - vx) ? lo - 1 : lo;
    if (best !== hover) setHover(best);
  };
  const first = points[0].at;
  const last = points[points.length - 1].at;
  return (
    <figure className="tr-chart" ref={box}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`有効証拠金の推移(${jstShort(first)}〜${jstShort(last)})。今 ${money(points[points.length - 1].equity)}`}
        onPointerMove={(e) => pick(e.clientX, e.currentTarget.getBoundingClientRect())}
        onPointerLeave={() => setHover(null)}
      >
        {floors.map((f) =>
          typeof f.value === "number" && Number.isFinite(f.value) ? (
            <g key={f.label} className={`tr-floor ${f.tone}`}>
              <line x1={PAD.l} x2={W - PAD.r} y1={y(f.value)} y2={y(f.value)} />
              <text x={W - PAD.r + 6} y={y(f.value) + 4}>
                {f.label}
              </text>
            </g>
          ) : null
        )}
        <path className="tr-balance" d={geo.balance} />
        <path className="tr-equity" d={geo.equity} />
        <text className="tr-axis" x={PAD.l} y={H - 6}>
          {jstShort(first)}
        </text>
        <text className="tr-axis" x={W - PAD.r} y={H - 6} textAnchor="end">
          {jstShort(last)}
        </text>
        {hp && (
          <g className="tr-hover">
            <line x1={hx} x2={hx} y1={PAD.t} y2={H - PAD.b} />
            <circle cx={hx} cy={y(hp.equity)} r={4} />
          </g>
        )}
      </svg>
      <figcaption className="tr-chart-cap">
        {hp ? (
          <>
            {jstShort(hp.at)} 有効証拠金 <b>{money(hp.equity)}</b>・残高 {money(hp.balance)}
          </>
        ) : (
          <>太い線が有効証拠金、細い線が残高です。線に指を置くと、その時の値が出ます</>
        )}
      </figcaption>
    </figure>
  );
}
