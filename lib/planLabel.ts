/** 題名の頭の【名前】。無ければ null(計画の見つけ方は lib/plans.ts。画面でも使うので、台帳を読まない別のファイルに置く) */
export function planLabel(title: string): string | null {
  const m = /^【([^】]{1,30})】/.exec(title.trim());
  return m ? m[1].trim() || null : null;
}

/**
 * 題名の頭の【名前】が label と同じ時だけ、その【名前】を外す(#638 の続き)。
 * 領域の見出しが計画名を言っているので、段ごとに繰り返さない。別の計画の【名前】は、見分ける手掛かりなので残す。
 * 外すと空になる題名は、そのまま返す
 */
export function withoutPlanLabel(title: string, label: string): string {
  if (planLabel(title) !== label) return title;
  return title.trim().replace(/^【[^】]*】\s*/, "") || title;
}
