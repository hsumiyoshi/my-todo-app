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

export interface Region<P, N, C> {
  /** サーバーが決めた領域。頼んでいない時(古い応答)は null */
  chain: C | null;
  /**
   * 領域の中の連なり(矢印でつながった塊ごと)。同じ計画に、つながっていない連なりが2本あれば、2つ入る(#649)。
   * プロジェクトで絞って1つの連なりが2つに分かれた時も、同じ領域の中に並べる。カードが1枚も残らない領域は空
   */
  parts: LaidChain<P>[];
  /** 領域の下の段に出す、矢印の無い段 */
  rest: N[];
  /** 領域の中の、あなたの番のカードの数(連なり + 矢印の無い段。画面に出ている物だけ) */
  mine: number;
}

/**
 * 置いた連なりを、サーバーの決めた領域ごとにまとめる。
 * - 同じ領域の連なりは、1つの領域の中に並べる(同じ計画の2本の連なり。#649)。見出しと矢印の無い段は、領域に1つだけ
 * - 領域の並びは、その領域の初めの連なりの位置で決める(置いた順 = 前提待ちのある連なりが先、次に段の多い連なりが先)
 * - 絞った結果、連なりのカードが1枚も残らない領域でも、矢印の無い段が残っていれば出す(絞ると消える、を防ぐ)
 */
export function matchRegions<P extends { id: string; mine?: boolean }, C extends RegionSource<{ mine?: boolean }>>(
  laid: LaidChain<P>[],
  chains: C[]
): Region<P, C["rest"][number], C>[] {
  type N = C["rest"][number];
  const count = (list: { mine?: boolean }[]) => list.filter((n) => n.mine).length;
  const out: Region<P, N, C>[] = [];
  const byKey = new Map<string, Region<P, N, C>>();
  for (const g of laid) {
    const ids = new Set(g.placed.map((n) => n.id));
    const chain = chains.find((c) => c.nodeIds.some((id) => ids.has(id))) ?? null;
    const home = chain ? byKey.get(chain.key) : undefined;
    if (home) {
      home.parts.push(g);
      home.mine += count(g.placed);
      continue;
    }
    const rest: N[] = chain ? chain.rest : [];
    const region: Region<P, N, C> = { chain, parts: [g], rest, mine: count(g.placed) + count(rest) };
    out.push(region);
    if (chain) byKey.set(chain.key, region);
  }
  const leftover = chains
    .filter((c) => !byKey.has(c.key) && c.rest.length > 0)
    .map((c): Region<P, N, C> => ({ chain: c, parts: [], rest: c.rest as N[], mine: count(c.rest) }));
  return [...out, ...leftover];
}
