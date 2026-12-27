/**
 * 読んでいた所へ戻す(36回目のレビュー。面と右の欄は #1758)。
 * 中身を読み終えるまでは、送る所が無いか短くて届かない。届くまで待ち、先に人が動かしたらやめる
 */
export function seekScroll(find: () => HTMLElement | null | undefined, y: number): () => void {
  let frame = 0;
  const until = Date.now() + 5_000;
  const stop = () => {
    cancelAnimationFrame(frame);
    window.removeEventListener("pointerdown", stop, true);
    window.removeEventListener("wheel", stop, true);
  };
  const step = () => {
    const el = find();
    if (el && el.scrollHeight - el.clientHeight >= y) {
      el.scrollTop = y;
      return stop();
    }
    if (Date.now() >= until) return stop();
    frame = requestAnimationFrame(step);
  };
  window.addEventListener("pointerdown", stop, { capture: true, passive: true });
  window.addEventListener("wheel", stop, { capture: true, passive: true });
  step();
  return stop;
}
