/**
 * タスクを読まない AI(#1716)。決まった仕事だけを回し、start_session も一覧も読まない。
 * 名指ししても届かず、24時間後に共有プールへ戻るだけだった(聞き取りAI あての #1693)。
 * 担当の選択肢に出さず、名指しも断る。やり方を変えたい時は、その仕事の手順を持つ AI に頼む。
 * 読む手順を足す案は採らない。聞き取りAI は、外で録った会話を読み続ける AI で、頼まれ事まで受けると役目が広がる。
 * データベースに触れない(画面からも使う)
 */
const TASKLESS: Readonly<Record<string, { name: string; ask: string }>> = {
  "claude-code:voice": { name: "聞き取りAI", ask: "開発AI(claude-code:app-dev)" },
  "claude-code:suggest": { name: "おすすめAI", ask: "開発AI(claude-code:app-dev)" },
  "claude-code:mail": { name: "メールの取り込み", ask: "プライベートAI(claude-code:private)" },
};

export function isTaskless(id: string): boolean {
  return Object.hasOwn(TASKLESS, id);
}

/** 名指しを断る文。タスクを読む AI なら null */
export function tasklessError(id: string | null | undefined): string | null {
  if (!id || !isTaskless(id)) return null;
  const { name, ask } = TASKLESS[id];
  return `${name}は、タスクを読みません。名指ししても届かないので、担当にできません。${name}のやり方を変えたい時は、${ask}に頼んでください`;
}
