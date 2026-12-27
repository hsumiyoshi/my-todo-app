/**
 * 押した所の下に別のボタンが来た時の、続けての押下を捨てる(36回目のレビュー)。
 *
 * 番号の小さな窓で「タスクを開く」を押すと、開いた窓の「勧めのとおり送る」が同じ場所に出る。
 * 指が2回当たると、読んでいない報告に返事が届いた。「完了にする」で窓が閉じた時は、下のタブに当たって別の画面へ移った。
 * 同じ場所の、短い間の押下だけを捨てる。別の場所と、キーボードの操作は、いつも効く
 */
export const GUARD_MS = 1_500;
/** 同じ場所と見る幅(px)。続けて押した指のずれは、これより小さい */
export const GUARD_PX = 40;

interface Spot {
  x: number;
  y: number;
}
let last: Spot | null = null;
let guard: (Spot & { until: number }) | null = null;

/** この押下を捨てるか。detail が0の物は、キーボードか読み上げの操作 */
export function repeated(g: (Spot & { until: number }) | null, e: { clientX: number; clientY: number; detail: number }, now: number): boolean {
  return !!g && now < g.until && e.detail > 0 && Math.hypot(e.clientX - g.x, e.clientY - g.y) <= GUARD_PX;
}

if (typeof window !== "undefined") {
  window.addEventListener("pointerdown", (e) => (last = { x: e.clientX, y: e.clientY }), { capture: true, passive: true });
  window.addEventListener(
    "click",
    (e) => {
      if (!repeated(guard, e, Date.now())) return;
      e.preventDefault();
      e.stopPropagation();
    },
    { capture: true }
  );
}

/** 押した事で画面が入れ替わる時に呼ぶ。最後に押した場所の、続けての押下を少しの間捨てる */
export function guardLastTap(now = Date.now()): void {
  if (last) guard = { ...last, until: now + GUARD_MS };
}
