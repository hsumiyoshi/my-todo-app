/**
 * 開いている詳細の欄に、別の所(AI・ほかの端末)で変わった値を入れる(#1023)。
 * 人間は「タスクモーダルを開いている時に内容が更新されたら、表示を最新化してほしい。入力中の情報は保持して」と頼んだ。
 * 前は、一度でも欄を触ると、閉じて開き直すまで、どの欄もサーバーの値で直さなかった。
 *
 * 欄ごとに3つを比べる。base = 前にサーバーから受け取った値、mine = 今の欄、theirs = 新しくサーバーから受け取った値。
 * - 書きかけでない欄(mine と base が同じ)は、新しい値にする(taken)
 * - 書きかけの欄(mine と base が違う)は、書きかけを残す
 * - 書きかけの欄が、別の所でも違う値に変わっていたら conflicts に入れる(知らせるため)
 * 画面にもサーバーにも依らない(テストで固定する)
 */
export function mergeForm<T extends Record<string, string>>(
  base: T,
  mine: T,
  theirs: T
): { form: T; taken: (keyof T)[]; conflicts: (keyof T)[] } {
  const form = { ...mine };
  const taken: (keyof T)[] = [];
  const conflicts: (keyof T)[] = [];
  for (const k of Object.keys(theirs) as (keyof T)[]) {
    if (mine[k] === base[k]) {
      if (theirs[k] !== mine[k]) {
        form[k] = theirs[k];
        taken.push(k);
      }
    } else if (theirs[k] !== base[k] && theirs[k] !== mine[k]) {
      conflicts.push(k);
    }
  }
  return { form, taken, conflicts };
}

/** 書きかけと重なった欄の名前(知らせに出す) */
export const FIELD_LABELS: Record<string, string> = {
  title: "題名",
  description: "説明",
  status: "状態",
  dueDate: "締切",
  scheduledDate: "予定日",
  project: "プロジェクト",
  tags: "タグ",
  estimateMin: "見積り",
  assigneeType: "担当",
  assigneeId: "担当",
  priority: "優先度",
  acceptance: "受け入れ条件",
  waitingFor: "待ち相手",
  links: "関連資料",
  recur: "繰り返し",
  span: "期間",
  blockDate: "時間",
  blockStart: "時間",
  blockEnd: "時間",
  aiModel: "モデル",
  aiEffort: "effort",
};

/** 知らせの文。重なった欄が無ければ空 */
export function conflictNote(keys: string[]): string {
  const names = [...new Set(keys.map((k) => FIELD_LABELS[k] ?? "ほかの欄"))];
  if (names.length === 0) return "";
  return `「${names.join("・")}」は、あなたが書いている間に、別の所で変わりました。書きかけを残しています(保存すると、あなたの書いた内容になります)`;
}
