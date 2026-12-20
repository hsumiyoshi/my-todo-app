/**
 * タスクの窓の「秘書に聞く」(#1564)。人間は「タスクモーダル開きながらでも秘書と会話したい」と書いた。
 * 押すと秘書の窓を開き、書く欄が空なら、そのタスクの番号を頭に入れる(秘書は番号でタスクを読む。get_task)。
 * 書きかけがある時は、書きかけを変えない(消さない・前に足さない)。
 * DB を読む物は import しない(端末の部品とユニットテストの両方で使う)
 */
export function draftAbout(draft: string, seq: number | null): string {
  if (seq === null || !Number.isInteger(seq) || seq <= 0) return draft;
  if (draft.trim() !== "") return draft;
  return `#${seq} `;
}
