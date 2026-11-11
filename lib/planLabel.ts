/** 題名の頭の【名前】。無ければ null(計画の見つけ方は lib/plans.ts。画面でも使うので、台帳を読まない別のファイルに置く) */
export function planLabel(title: string): string | null {
  const m = /^【([^】]{1,30})】/.exec(title.trim());
  return m ? m[1].trim() || null : null;
}
