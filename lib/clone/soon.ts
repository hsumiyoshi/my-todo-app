/**
 * AI の報告・質問が届いた時に、秘書の下書きを早く作り始める(#1625 の2つ目の段)。
 *
 * 前は毎時の回だけが下書きを作っていた。人間の返事は、報告が届いてから真ん中の値で15分ほどで、案が間に合わない事が多かった。
 * - 届いてから SOON_MS 待って動かす。続けて届いた物は、1回にまとめる(費用を物の数だけ増やさない)
 * - 費用が今月の日割りより多い時は動かさず、今までどおり毎時の回に任せる(lib/clone/run.ts の soonAllowed)
 * - ほかの回が動いていれば、終わるまで待って試し直す。それでも動けなければ、毎時の回が拾う
 *
 * lib/tasks.ts と lib/questions.ts から呼ぶ。run.ts はその2つを読むので、ここで先に読むと輪になる。動かす時に読む
 */

/** 届いてから動かすまでの間(ミリ秒)。続けて届いた物をまとめる */
export const SOON_MS = 60_000;
/** ほかの回が動いている時に、試し直す数 */
export const SOON_TRIES = 10;

const g = globalThis as unknown as { __cloneSoon?: ReturnType<typeof setTimeout> | null };

/** テストの中で動かす時の間(ミリ秒)。null なら、テストの中では動かさない */
let testMs: number | null = null;

/** 自分からは動かない環境(テストの中・CLONE_AUTO=off。lib/clone/run.ts の autoOff と同じ) */
const off = () => testMs === null && (!!process.env.NODE_TEST_CONTEXT || process.env.CLONE_AUTO === "off");

function arm(triesLeft: number): void {
  g.__cloneSoon = setTimeout(() => {
    g.__cloneSoon = null;
    void import("./run")
      .then(({ kickDrafts }) => {
        // 待つ間に別の報告が届いて掛け直していれば、そちらに任せる
        if (kickDrafts(new Date(), { evenInTests: testMs !== null }) === "busy" && triesLeft > 0 && !g.__cloneSoon) arm(triesLeft - 1);
      })
      .catch((e) => console.error("clone: soon failed", e instanceof Error ? e.message : e));
  }, testMs ?? SOON_MS);
  g.__cloneSoon.unref?.();
}

/** AI の報告・質問が届いた。待っている物が既にあれば、それに相乗りする。掛けたら true */
export function draftsSoon(): boolean {
  if (off() || g.__cloneSoon) return false;
  arm(SOON_TRIES);
  return true;
}

/** テストだけが使う: 間を決めて動かす。null で止め、待っている物もやめる */
export function setSoonForTest(ms: number | null): void {
  testMs = ms;
  if (ms === null && g.__cloneSoon) {
    clearTimeout(g.__cloneSoon);
    g.__cloneSoon = null;
  }
}
