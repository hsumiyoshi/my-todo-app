/**
 * 画面・通知に出すAIの名前。呼び名があればそれ、無ければ「AI <名前>」。
 * 呼び名に「AI」が入っていなければ前に付ける(人の名前の呼び名で、人間の投稿と取り違えないように)。
 * 画面と台帳の両方から使うので、データベースに触れない
 */
export function aiDisplayName(sessionId: string, aliases: Record<string, string>): string {
  const alias = aliases[sessionId];
  if (alias) return /AI/i.test(alias) ? alias : `AI ${alias}`;
  // 作業用の子のセッション(#814 の C)。名前が「親の名前-札」なら、親の呼び名に札を添える(例: 事業AI(work))
  const parent = Object.keys(aliases)
    .filter((k) => sessionId.startsWith(`${k}-`) && sessionId.length > k.length + 1)
    .sort((a, b) => b.length - a.length)[0];
  if (parent) return `${aiDisplayName(parent, aliases)}(${sessionId.slice(parent.length + 1)})`;
  const name = sessionId.replace(/^[\w-]+:/, "");
  return name ? `AI ${name}` : "AI";
}
