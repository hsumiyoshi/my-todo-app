/**
 * 依存図の領域(#638 の続き)。画面が置いた連なりに、サーバーが決めた領域(名前・済みの数・矢印の無い段)を合わせる。
 * 画面(components/DepsView.tsx)から使う。台帳を読まないので、テストで確かめやすいように分けてある
 */
export interface RegionSource<N> {
  /** 領域のキー("chain:<いちばん小さい番号>") */
  key: string;
  /** 連なりのカードのID */
  nodeIds: string[];
  /** 同じ【名前】で、矢印の無い段 */
  rest: N[];
}

export interface LaidChain<P> {
  placed: P[];
  width: number;
  height: number;
}

export interface Region<P, N, C> extends LaidChain<P> {
  /** サーバーが決めた領域。頼んでいない時(古い応答)は null */
  chain: C | null;
  /** 領域の下の段に出す、矢印の無い段 */
  rest: N[];
  /** 領域の中の、あなたの番のカードの数(連なり + 矢印の無い段。画面に出ている物だけ) */
  mine: number;
}

/**
 * 置いた連なりごとに、領域を1つ作る。
 * - プロジェクトで絞って1つの連なりが2つに分かれた時は、矢印の無い段を初めの方にだけ付ける(同じ段を2回出さない)
 * - 絞った結果、連なりのカードが1枚も残らない領域でも、矢印の無い段が残っていれば出す(絞ると消える、を防ぐ)
 */
export function matchRegions<P extends { id: string; mine?: boolean }, C extends RegionSource<{ mine?: boolean }>>(
  laid: LaidChain<P>[],
  chains: C[]
): Region<P, C["rest"][number], C>[] {
  type N = C["rest"][number];
  const taken = new Set<string>();
  const mine = (placed: P[], rest: N[]) => placed.filter((n) => n.mine).length + rest.filter((n) => n.mine).length;
  const withChain = laid.map((g) => {
    const ids = new Set(g.placed.map((n) => n.id));
    const chain = chains.find((c) => c.nodeIds.some((id) => ids.has(id))) ?? null;
    const rest: N[] = chain && !taken.has(chain.key) ? chain.rest : [];
    if (chain) taken.add(chain.key);
    return { ...g, chain, rest, mine: mine(g.placed, rest) };
  });
  const leftover = chains
    .filter((c) => !taken.has(c.key) && c.rest.length > 0)
    .map((c) => ({ placed: [] as P[], width: 0, height: 0, chain: c as C | null, rest: c.rest as N[], mine: mine([], c.rest) }));
  return [...withChain, ...leftover];
}
