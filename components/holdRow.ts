/**
 * 押した所に、次に押す行を残す(#1512)。
 *
 * ホームの一覧で「今日やる」の旗(⚑)を押すと、上の「今日やる」の欄に行が増え、押した行は下の欄から消える。
 * 2つは別々に読み直すので、一覧が2回上下にずれ、指の下に別の行が来ていた(人間がスマホで続けて押せなかった)。
 *
 * - 押した時の旗の、画面の上での高さを覚える
 * - 一覧が描き直されるたびに、押した行の旗が同じ高さに来るよう、画面を動かす。
 *   押した行が消えたら、その次の行の旗を同じ高さに置く(上から順に続けて押せる)
 * - 人間が自分で画面を動かしたら(指で引く・ホイール)、すぐにやめる。次の旗を押したら、前の分はやめて新しく覚える
 * - 読み直しが終わってから少し待ってやめる。読み直しが遅い時のため、旗の口が返るまでは続ける(長くても HOLD_MAX_MS まで)
 */

/** 行の印。ホームの一覧の行だけに付ける(ほかの画面の旗では動かさない) */
export const HOLD_ATTR = "data-hold-row";
/** 旗の口が返ってから、描き直しを待つ長さ */
export const HOLD_AFTER_MS = 2500;
/** どんなに遅くても、ここでやめる */
export const HOLD_MAX_MS = 12_000;
/** 押した行の後ろで、代わりに置く行を探す数 */
const NEXT_ROWS = 20;

export interface Hold {
  /** 旗の口が返った。ここから HOLD_AFTER_MS だけ続けてやめる */
  settle: () => void;
  stop: () => void;
}

let current: Hold | null = null;

/** 行の中の旗の、画面の上での真ん中の高さ。旗が無い行は、行の上の端 */
export function pointOf(row: Element): number {
  const flag = row.querySelector(".today-flag");
  const r = (flag ?? row).getBoundingClientRect();
  return flag ? r.top + r.height / 2 : r.top;
}

/** 行を動かしている箱(縦に流せる一番近い親)。無ければ画面全体 */
export function scrollerOf(el: Element): HTMLElement | null {
  for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY;
    if ((oy === "auto" || oy === "scroll") && p.scrollHeight > p.clientHeight) return p;
  }
  return null;
}

/**
 * 押した行と、その後ろの行の印(タスクの id)を、画面の並びの順に返す。
 * 押した行が消えたら、ここの順で次に残っている行を置く
 */
export function rowsFrom(row: Element): string[] {
  const all = Array.from(document.querySelectorAll(`[${HOLD_ATTR}]`));
  const i = all.indexOf(row);
  if (i < 0) return [];
  return all.slice(i, i + 1 + NEXT_ROWS).map((r) => r.getAttribute(HOLD_ATTR) ?? "");
}

/**
 * 旗を押した。押した旗の行を、指の下に残し始める。行の印の無い所(ほかの画面)では何もしない
 */
export function holdRowUnderFinger(button: Element): Hold | null {
  const row = button.closest(`[${HOLD_ATTR}]`);
  if (!row) return null;
  current?.stop();
  const ids = rowsFrom(row);
  const y0 = pointOf(row);
  const scroller = scrollerOf(row);
  const started = performance.now();
  let until = started + HOLD_MAX_MS;
  let frame = 0;
  let stopped = false;

  const find = () => {
    for (const id of ids) {
      const el = document.querySelector(`[${HOLD_ATTR}="${CSS.escape(id)}"]`);
      if (el) return el;
    }
    return null;
  };
  const tick = () => {
    if (stopped) return;
    const el = find();
    if (el) {
      const dy = pointOf(el) - y0;
      if (Math.abs(dy) >= 1) {
        if (scroller) scroller.scrollTop += dy;
        else window.scrollBy(0, dy);
      }
    }
    if (performance.now() >= until) return hold.stop();
    frame = requestAnimationFrame(tick);
  };
  const onUser = () => hold.stop();
  const hold: Hold = {
    settle: () => {
      until = Math.min(until, performance.now() + HOLD_AFTER_MS);
    },
    stop: () => {
      if (stopped) return;
      stopped = true;
      cancelAnimationFrame(frame);
      window.removeEventListener("wheel", onUser);
      window.removeEventListener("touchmove", onUser);
      if (current === hold) current = null;
    },
  };
  window.addEventListener("wheel", onUser, { passive: true });
  window.addEventListener("touchmove", onUser, { passive: true });
  current = hold;
  frame = requestAnimationFrame(tick);
  return hold;
}
