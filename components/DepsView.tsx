"use client";

import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import AttentionBell from "./AttentionBell";
import StatusIcon from "./StatusIcon";
import { REFRESH_EVENT } from "./QuickAdd";
import { usePolling } from "./usePolling";
import { OPEN_TASK_EVENT, openTask } from "./taskActions";
import { actorInfo, STATUS_LABELS } from "./types";
import { PHONE_MQ } from "./phone";
import { todayLocal } from "./dates";
import DepsTurns, { type TurnRow } from "./DepsTurns";
import { useOutsidePan } from "./useOutsidePan";
import { matchesTokens, searchTokens } from "@/lib/graphSearch";
import { withoutPlanLabel } from "@/lib/planLabel";
import { matchRegions } from "@/lib/graphRegions";
import { rankTurns, TIER_LABELS, turnReasons, type TurnTier } from "@/lib/turnRank";

const RESOLVED = ["done", "archived"];

interface GraphNode {
  id: string;
  seq: number | null;
  title: string;
  status: string;
  project: string | null;
  assigneeType: string;
  assigneeId: string | null;
  dueDate: string | null;
  scheduledDate: string | null;
  priority: number | null;
  blocked: boolean;
  doing: boolean;
  held: boolean;
  ready: boolean;
  waiting: number;
  /** 人間の番(#632) */
  mine: boolean;
}
interface GraphEdge {
  from: string;
  to: string;
}
/** 矢印の無い、同じ計画のタスクの枠(#638) */
interface PlanGroup {
  key: string;
  kind: "parent" | "label";
  title: string;
  parentId: string | null;
  parentSeq: number | null;
  total: number;
  done: number;
  nodes: GraphNode[];
}
/** 矢印でつながった連なりの領域(#638 の続き)。名前・済みの数・同じ【名前】の矢印の無い段 */
interface ChainRegion {
  key: string;
  title: string;
  labeled: boolean;
  nodeIds: string[];
  rest: GraphNode[];
  total: number;
  done: number;
}
type Graph = { nodes: GraphNode[]; edges: GraphEdge[]; singles?: GraphNode[]; groups?: PlanGroup[]; chains?: ChainRegion[] };

type CardState = "resolved" | "blocked" | "doing" | "held" | "ready" | "open";
const stateOf = (n: GraphNode): CardState =>
  RESOLVED.includes(n.status) ? "resolved" : n.blocked ? "blocked" : n.doing ? "doing" : n.held ? "held" : n.ready ? "ready" : "open";
const stateLabel = (n: GraphNode): string => {
  const state = stateOf(n);
  return state === "blocked"
    ? "🔒 前提待ち"
    : state === "doing"
      ? "◐ 着手中"
      : state === "held"
        ? "⏳ 待ち"
        : state === "ready"
          ? "▶ 着手可"
          : state === "resolved"
            ? STATUS_LABELS[n.status]
            : "";
};
const whoOf = (n: GraphNode) => (n.assigneeType === "ai" ? (n.assigneeId ? actorInfo(`ai:${n.assigneeId}`).label : "AI") : "自分");
/** 計画の枠の中では、題名の頭の【計画名】を外す(枠の題名と重なる) */
const stripLabel = (title: string) => title.replace(/^\s*【[^】]*】\s*/, "") || title;

const NO_PROJECT = "__none__";
/** 「単発のタスクも出す」を端末に覚える鍵(#632) */
const SINGLES_KEY = "todo:deps-singles";
/** スマホで出している方(図か、あなたの番の一覧か)。端末に覚える鍵 */
const PANE_KEY = "todo:deps-pane";
type Pane = "graph" | "turns";

/** 図の寸法。横向き(PC)は前提を左、縦向き(スマホ)は前提を上に置く */
const SIZE = {
  h: { w: 210, h: 80, layerGap: 56, siblingGap: 14 },
  v: { w: 160, h: 84, layerGap: 40, siblingGap: 10 },
};
/** 広い画面(1280px 以上)の横向き。カードを大きくし、題名を3行まで見せる(210x80px のままだった) */
const SIZE_WIDE = { w: 260, h: 96, layerGap: 64, siblingGap: 16 };
type Size = (typeof SIZE)["h"];

interface Placed extends GraphNode {
  x: number;
  y: number;
}
/** 連なり1つ分の置き方。カードの場所は、この連なりの左上から測る(連なりごとに、領域で囲んで描くため。#638 の続き) */
interface LaidGroup {
  placed: Placed[];
  width: number;
  height: number;
}

/**
 * 依存の連なりごとに、前提から後続へ段に並べる。段は「最も長い前提の連なり」の長さで決める。
 * 同じ段の中は、前提の並び順の平均で並べて矢印の交差を減らす
 */
function layout(nodes: GraphNode[], edges: GraphEdge[], dir: "h" | "v", S: Size) {
  const pre = new Map<string, string[]>();
  const post = new Map<string, string[]>();
  for (const e of edges) {
    pre.set(e.to, [...(pre.get(e.to) ?? []), e.from]);
    post.set(e.from, [...(post.get(e.from) ?? []), e.to]);
  }
  // つながっている塊に分ける
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const groupOf = new Map<string, number>();
  const groups: GraphNode[][] = [];
  for (const n of nodes) {
    if (groupOf.has(n.id)) continue;
    const g: GraphNode[] = [];
    const stack = [n.id];
    while (stack.length) {
      const id = stack.pop()!;
      if (groupOf.has(id) || !byId.has(id)) continue;
      groupOf.set(id, groups.length);
      g.push(byId.get(id)!);
      stack.push(...(pre.get(id) ?? []), ...(post.get(id) ?? []));
    }
    groups.push(g);
  }
  // 詰まっている塊(前提待ちがある)を先に、次に大きい塊を先に
  groups.sort((a, b) => Number(b.some((n) => n.blocked)) - Number(a.some((n) => n.blocked)) || b.length - a.length);

  const layerMemo = new Map<string, number>();
  const layerOf = (id: string): number => {
    if (layerMemo.has(id)) return layerMemo.get(id)!;
    const ps = (pre.get(id) ?? []).filter((p) => byId.has(p));
    const l = ps.length ? Math.max(...ps.map(layerOf)) + 1 : 0;
    layerMemo.set(id, l);
    return l;
  };

  // 塊ごとに置く(横向きは段が横に伸び、縦向きは段が下に伸びる)。塊は、画面で縦に積む
  const laid: LaidGroup[] = [];
  const unitAlong = (dir === "h" ? S.w : S.h) + S.layerGap;
  const unitAcross = (dir === "h" ? S.h : S.w) + S.siblingGap;
  for (const g of groups) {
    const placed: Placed[] = [];
    const layers: GraphNode[][] = [];
    for (const n of g) (layers[layerOf(n.id)] ??= []).push(n);
    const order = new Map<string, number>();
    layers.forEach((layer, li) => {
      if (li > 0) {
        const score = (n: GraphNode) => {
          const ps = (pre.get(n.id) ?? []).map((p) => order.get(p)).filter((v): v is number => v !== undefined);
          return ps.length ? ps.reduce((a, b) => a + b, 0) / ps.length : 0;
        };
        layer.sort((a, b) => score(a) - score(b) || (a.seq ?? 0) - (b.seq ?? 0));
      } else {
        layer.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
      }
      layer.forEach((n, i) => order.set(n.id, i));
    });
    const breadth = Math.max(...layers.map((l) => l.length));
    layers.forEach((layer, li) => {
      // 段の中で少ない物は真ん中に寄せる
      const shift = (breadth - layer.length) / 2;
      layer.forEach((n, i) => {
        const along = li * unitAlong;
        const across = (i + shift) * unitAcross;
        placed.push({ ...n, x: dir === "h" ? along : across, y: dir === "h" ? across : along });
      });
    });
    const gw = dir === "h" ? layers.length * unitAlong - S.layerGap : breadth * unitAcross - S.siblingGap;
    const gh = dir === "h" ? breadth * unitAcross - S.siblingGap : layers.length * unitAlong - S.layerGap;
    laid.push({ placed, width: gw, height: gh });
  }
  return laid;
}

/** 依存図。業務AIが登録した「AはBが終わるまで着手できない」を、前提→後続の矢印で見せる */
export default function DepsView() {
  const router = useRouter();
  const [graph, setGraph] = useState<Graph | null>(null);
  const [failed, setFailed] = useState(false);
  const [project, setProject] = useState<string>("");
  const [showDone, setShowDone] = useState(false);
  // 矢印の無いタスクも、同じ画面で同じ手順(開く→読む→書く→AIに渡す)で進める(#632)。選んだかどうかは端末に覚える
  const [showSingles, setShowSingles] = useState(false);
  // 端末の覚えを読むまでは、図を読み込まない。読む前に1回、読んだ後にもう1回と読み込むと、
  // 先の読み込み(単発なし)が後から返り、単発のタスクが消えることがあった(E2E を重ねて流した時に出た)
  const [singlesRead, setSinglesRead] = useState(false);
  useEffect(() => {
    try {
      setShowSingles(localStorage.getItem(SINGLES_KEY) === "1");
    } catch {
      // 覚えを読めない時は、出さない
    }
    setSinglesRead(true);
  }, []);
  const toggleSingles = (on: boolean) => {
    setShowSingles(on);
    try {
      localStorage.setItem(SINGLES_KEY, on ? "1" : "0");
    } catch {
      // 覚えられなくても、この画面の間は効く
    }
  };
  const [focus, setFocus] = useState<string | null>(null);
  // 探す語(#637)。入れている間、一覧は探した結果になり、図は当たらないカードを薄くする
  const [query, setQuery] = useState("");
  // スマホでは、図と一覧を切り替えて出す(#660。一覧を図の上に置くと、図が画面の下へ押し出されて見えなかった)。
  // 初めは図。選んだ方は、端末に覚える
  const [pane, setPane] = useState<Pane>("graph");
  useEffect(() => {
    try {
      const saved = localStorage.getItem(PANE_KEY);
      if (saved === "graph" || saved === "turns") setPane(saved);
    } catch {
      // 覚えが読めなければ、図のまま
    }
  }, []);
  // 図を隠す前の、図の中の送りの位置(隠すと、ブラウザが位置を捨てる)と、図を出した時に真ん中へ持って来るカード
  const panAt = useRef<{ left: number; top: number } | null>(null);
  const pendingCenter = useRef<string | null>(null);
  // 枠を光らせるカード。一覧の ◎ で動いた先は少しの間だけ、詳細を開いたタスクは次に動くまで光らせる
  const [located, setLocated] = useState<string | null>(null);
  const locatedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (locatedTimer.current && clearTimeout(locatedTimer.current)), []);
  // カードを直に押して開いた時の印(押した場所がずれないよう、図は動かさない)
  const clickedCard = useRef<string | null>(null);
  const [narrow, setNarrow] = useState(false);
  // 図を掴んで動かす(見える範囲)。動かした直後の click を抑える印
  const panRef = useRef<HTMLDivElement>(null);
  const panned = useRef(false);
  const [wide, setWide] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia(PHONE_MQ);
    const mw = window.matchMedia("(min-width: 1280px)");
    const on = () => {
      setNarrow(mq.matches);
      setWide(mw.matches);
    };
    on();
    mq.addEventListener("change", on);
    mw.addEventListener("change", on);
    return () => {
      mq.removeEventListener("change", on);
      mw.removeEventListener("change", on);
    };
  }, []);

  /** スマホの切り替え。図から離れる時は、図の中の送りの位置を覚える */
  const choosePane = (next: Pane) => {
    const pan = panRef.current;
    if (pane === "graph" && next !== "graph" && pan) panAt.current = { left: pan.scrollLeft, top: pan.scrollTop };
    setPane(next);
    try {
      localStorage.setItem(PANE_KEY, next);
    } catch {
      // 覚えられなくても、この画面の間は選んだ方を出す
    }
  };
  /** 図の中のカードを、枠の真ん中へ持って来る(枠の中だけを動かす) */
  const centerOn = (id: string, behavior: ScrollBehavior = "smooth") => {
    const pan = panRef.current;
    const el = pan?.querySelector<HTMLElement>(`[data-node-id="${id}"]`);
    if (!pan || !el) return;
    const frame = pan.getBoundingClientRect();
    const at = el.getBoundingClientRect();
    pan.scrollTo({
      left: pan.scrollLeft + (at.left - frame.left) - (pan.clientWidth - at.width) / 2,
      top: pan.scrollTop + (at.top - frame.top) - (pan.clientHeight - at.height) / 2,
      behavior,
    });
  };
  const centerOnRef = useRef(centerOn);
  centerOnRef.current = centerOn;
  // 図を出し直した時は、送りの位置を戻す。その間に一覧で選んだカードがあれば、そこへ動く
  useLayoutEffect(() => {
    const pan = panRef.current;
    if (!narrow || pane !== "graph" || !pan) return;
    if (panAt.current) {
      pan.scrollLeft = panAt.current.left;
      pan.scrollTop = panAt.current.top;
      panAt.current = null;
    }
    if (pendingCenter.current) {
      const id = pendingCenter.current;
      pendingCenter.current = null;
      centerOn(id, "auto");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pane, narrow]);

  // スマホの図は、画面の残りの高さにぴったり合わせ、画面(ページ)を動かさない(#660。タイムラインの日・週と同じ)。
  // 枠の上端の位置を測って CSS に渡し(--deps-top)、上の物の高さが変わったら測り直す
  useEffect(() => {
    const el = panRef.current;
    if (!el) return;
    const fit = () => {
      if (el.clientHeight === 0) return;
      const top = Math.round(el.getBoundingClientRect().top + window.scrollY);
      if (el.style.getPropertyValue("--deps-top") !== `${top}px`) el.style.setProperty("--deps-top", `${top}px`);
    };
    fit();
    const ro = new ResizeObserver(fit);
    const inner = el.closest(".content-inner");
    if (inner) ro.observe(inner);
    window.addEventListener("resize", fit);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", fit);
    };
  }, [pane, narrow, graph]);
  // 図の外から縦に払った指も、図の送りに使う(画面が動かないので、iPhone が画面全体を引き伸ばす。#652 の続きと同じ)
  useOutsidePan(panRef);

  // 読み込みの連番。切り替えの直後は、前の読み込みが後から返ることがある。最後に出した読み込みの結果だけを使う
  const loadSeq = useRef(0);
  const load = useCallback(async () => {
    if (!singlesRead) return;
    const my = ++loadSeq.current;
    try {
      // 矢印の無い計画の枠(#638)は、いつも頼む
      const params = ["groups=1", showDone ? "all=1" : "", showSingles ? "singles=1" : ""].filter(Boolean).join("&");
      const res = await fetch(`/api/deps?${params}`);
      if (res.status === 401) {
        router.push("/login");
        return;
      }
      const data = await res.json();
      if (my !== loadSeq.current) return;
      setGraph(data);
      setFailed(false);
    } catch {
      if (my === loadSeq.current) setFailed(true);
    }
  }, [router, showDone, showSingles, singlesRead]);
  useEffect(() => {
    void load();
    const on = () => void load();
    window.addEventListener(REFRESH_EVENT, on);
    return () => window.removeEventListener(REFRESH_EVENT, on);
  }, [load]);
  usePolling(load);

  const projects = useMemo(() => {
    const all = [...(graph?.nodes ?? []), ...(graph?.groups ?? []).flatMap((g) => g.nodes), ...(graph?.singles ?? [])];
    const set = new Set(all.map((n) => n.project ?? NO_PROJECT));
    return [...set].sort((a, b) => (a === NO_PROJECT ? 1 : b === NO_PROJECT ? -1 : a.localeCompare(b)));
  }, [graph]);

  // プロジェクトで絞る時は、そのプロジェクトのタスクが端にある矢印だけを残す(他プロジェクトの前提も見せる)
  const view = useMemo(() => {
    if (!graph) return null;
    const match = (n?: GraphNode) => !!n && (project === "" || (n.project ?? NO_PROJECT) === project);
    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    const edges = graph.edges.filter((e) => match(byId.get(e.from)) || match(byId.get(e.to)));
    const used = new Set(edges.flatMap((e) => [e.from, e.to]));
    // 単発のタスクは、切り替えを外した直後の読み直しを待たずに消す
    const singles = showSingles ? (graph.singles ?? []).filter((n) => match(n)) : [];
    // 計画の枠(#638)。プロジェクトで絞った時は、当たる段だけを残し、段の無くなった枠は出さない
    const groups = (graph.groups ?? []).map((g) => ({ ...g, nodes: g.nodes.filter((n) => match(n)) })).filter((g) => g.nodes.length > 0);
    // 連なりの領域(#638 の続き)。取り込んだ矢印の無い段も、プロジェクトで絞る
    const chains = (graph.chains ?? []).map((c) => ({ ...c, rest: c.rest.filter((n) => match(n)) }));
    return { nodes: graph.nodes.filter((n) => used.has(n.id)), edges, singles, groups, chains };
  }, [graph, project, showSingles]);

  const dir = narrow ? "v" : "h";
  const size: Size = dir === "h" && wide ? SIZE_WIDE : SIZE[dir];
  const laid = useMemo(() => (view ? layout(view.nodes, view.edges, dir, size) : null), [view, dir, size]);
  /** 連なりごとの領域(#638 の続き)。置いた連なりに、サーバーが決めた名前・済みの数・矢印の無い段を合わせる(lib/graphRegions.ts) */
  const regions = useMemo(() => matchRegions<Placed, ChainRegion>(laid ?? [], view?.chains ?? []), [laid, view]);

  // 指した(触れた)タスクの前提と後続の連なりだけを濃く見せる
  const lit = useMemo(() => {
    if (!focus || !view) return null;
    const set = new Set([focus]);
    for (const [key, next] of [
      ["to", "from"],
      ["from", "to"],
    ] as const) {
      const stack = [focus];
      while (stack.length) {
        const cur = stack.pop()!;
        for (const e of view.edges) {
          if (e[key] === cur && !set.has(e[next])) {
            set.add(e[next]);
            stack.push(e[next]);
          }
        }
      }
    }
    return set;
  }, [focus, view]);

  const counts = useMemo(() => {
    const ns = view?.nodes ?? [];
    return {
      blocked: ns.filter((n) => n.blocked).length,
      doing: ns.filter((n) => n.doing).length,
      held: ns.filter((n) => n.held).length,
      ready: ns.filter((n) => n.ready).length,
    };
  }, [view]);

  const S = size;
  // 画面に出ているカードのすべて(図 → 計画の枠 → 単発)
  const allNodes = useMemo<GraphNode[]>(
    () => [...regions.flatMap((r) => [...r.parts.flatMap((part) => part.placed), ...r.rest]), ...(view?.groups ?? []).flatMap((g) => g.nodes), ...(view?.singles ?? [])],
    [regions, view]
  );
  // あなたの番を、やる順に並べる(#637)。カードの札の番号・一覧・詳細の「前へ」「次へ」が、同じ順になる
  const today = todayLocal();
  const ranked = useMemo(() => rankTurns(allNodes.filter((n) => n.mine), today), [allNodes, today]);
  const turnOf = useMemo(() => new Map(ranked.map((r, i) => [r.node.id, { no: i + 1, tier: r.tier }])), [ranked]);
  const queue = useMemo(() => ranked.map((r) => r.node.id), [ranked]);
  // 探す(#637): 題名・番号・プロジェクト・担当・計画名に、語がすべて入るカード
  const tokens = useMemo(() => searchTokens(query), [query]);
  const searching = tokens.length > 0;
  const hits = useMemo(() => {
    if (!searching) return new Set<string>();
    const planOf = new Map((view?.groups ?? []).flatMap((g) => g.nodes.map((n) => [n.id, g.title] as const)));
    const text = (n: GraphNode) => `${n.title} #${n.seq ?? ""} ${n.project ?? ""} ${whoOf(n)} ${planOf.get(n.id) ?? ""}`;
    return new Set(allNodes.filter((n) => matchesTokens(text(n), tokens)).map((n) => n.id));
  }, [allNodes, view, tokens, searching]);
  const rows = useMemo<TurnRow[]>(() => {
    const row = (n: GraphNode): TurnRow => {
      const turn = turnOf.get(n.id);
      return {
        id: n.id,
        seq: n.seq,
        title: n.title,
        no: turn?.no ?? null,
        tier: turn?.tier ?? null,
        reasons: RESOLVED.includes(n.status) ? [] : turnReasons(n, today),
        state: stateLabel(n),
        who: whoOf(n),
      };
    };
    if (!searching) return ranked.map((r) => row(r.node));
    // 探した結果は、あなたの番(やる順)を先に、ほかは画面の並びのまま
    const found = allNodes.filter((n) => hits.has(n.id));
    return [...ranked.map((r) => r.node).filter((n) => hits.has(n.id)), ...found.filter((n) => !turnOf.has(n.id))].map(row);
  }, [allNodes, ranked, turnOf, hits, searching, today]);
  const shown = allNodes.length;

  /**
   * 詳細を開いたタスクを、図の中でも見える所へ動かし、枠を光らせたままにする(#637 の続き。利用者:
   * 「一覧から開いた時に、図の方もそのタスクの位置まで動いて、フォーカスが当たっていてほしい」)。
   * 一覧の行から開いた時と、詳細の「前へ」「次へ」で移った時に動く。動かすのは枠の中だけ(画面ごとは動かさない。
   * スマホでは、一覧の場所を見失う)。カードを直に押した時は、枠を光らせるだけにする
   */
  useEffect(() => {
    const onOpen = (e: Event) => {
      const id = (e as CustomEvent<{ id?: string }>).detail?.id;
      const pan = panRef.current;
      const el = id ? pan?.querySelector<HTMLElement>(`[data-node-id="${id}"]`) : null;
      if (!id || !pan || !el) return;
      if (locatedTimer.current) clearTimeout(locatedTimer.current);
      setLocated(id);
      if (clickedCard.current === id) {
        clickedCard.current = null;
        return;
      }
      // スマホで一覧を出している間は、図が隠れている。図を出した時に、このカードへ動く
      if (pan.clientHeight === 0) {
        pendingCenter.current = id;
        return;
      }
      centerOnRef.current(id);
    };
    window.addEventListener(OPEN_TASK_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_TASK_EVENT, onOpen);
  }, []);

  /** 一覧の ◎: 図の中のカードが見える所まで動かし、少しの間、枠を光らせる。スマホで一覧を出している時は、図に切り替える */
  const locate = (id: string) => {
    const pan = panRef.current;
    const el = pan?.querySelector<HTMLElement>(`[data-node-id="${id}"]`);
    if (!pan || !el) return;
    if (narrow && pane !== "graph") {
      // 図を出した後で、送りの位置を戻してから、このカードへ動く(上の useLayoutEffect)
      pendingCenter.current = id;
      choosePane("graph");
    } else {
      // 枠の中だけを動かす(画面ごと動かすと、見出しや一覧がずれる)
      centerOn(id);
    }
    setLocated(id);
    if (locatedTimer.current) clearTimeout(locatedTimer.current);
    locatedTimer.current = setTimeout(() => setLocated(null), 2600);
  };

  /** カード1枚。図の中(場所を指定)と、単発の並び(場所は流し込み)の両方で使う */
  const card = (n: GraphNode, style?: React.CSSProperties, title: string = n.title) => {
    const resolved = RESOLVED.includes(n.status);
    const state = stateOf(n);
    const turn = turnOf.get(n.id);
    // 薄くする: 指したカードの連なりの外(図の中だけ)と、探した語に当たらないカード
    const dim = (lit && style && !lit.has(n.id)) || (searching && !hits.has(n.id));
    return (
      <button
        key={n.id}
        type="button"
        data-node-id={n.id}
        className={`dep-node ${state} ${n.mine ? "mine" : ""} ${style ? "" : "single"} ${dim ? "dim" : ""} ${focus === n.id ? "focus" : ""} ${located === n.id ? "located" : ""}`}
        style={style}
        title={n.title}
        onMouseEnter={style ? () => setFocus(n.id) : undefined}
        onMouseLeave={style ? () => setFocus(null) : undefined}
        onClick={(e) => {
          e.stopPropagation();
          // 図を掴んで動かした後の離した指(マウス)では、カードを選ばない
          if (panned.current) return;
          clickedCard.current = n.id;
          openTask(n.id, undefined, queue);
        }}
      >
        <span className="dep-node-top">
          <StatusIcon status={n.status} size={12} />
          {n.seq !== null && <span className="task-id">#{n.seq}</span>}
          <span className={`dep-state ${state}`}>{stateLabel(n)}</span>
          {/* 優先度は、入っている時だけ出す(#637。ほとんどのタスクには入っていない) */}
          {n.priority !== null && !resolved && <span className={`dep-pri p${n.priority}`}>P{n.priority}</span>}
          {n.waiting > 0 && (
            <span className="dep-waiting" title="これが終わるのを待っているタスクの数(間接も含む)">
              {n.waiting}件が待つ
            </span>
          )}
        </span>
        <span className="dep-node-title">{title}</span>
        <span className="dep-node-foot">
          <span className="dep-node-who">
            {whoOf(n)}
            {n.project && project === "" ? ` · ${n.project}` : ""}
            {n.dueDate && !resolved && (
              <>
                {" · "}
                {/* 過ぎた締切と今日の締切は、色で分かるようにする(#637) */}
                <span className={n.dueDate.slice(0, 10) < today ? "dep-due late" : n.dueDate.slice(0, 10) === today ? "dep-due today" : "dep-due"}>
                  締切 {Number(n.dueDate.slice(5, 7))}/{Number(n.dueDate.slice(8, 10))}
                </span>
              </>
            )}
          </span>
          {/* 開く前に、自分が動く番のカードが分かるようにする(#632。番かどうかを確かめるために、カードを次々に開いていた)。
              番号は、やる順(#637)。横の一覧の番号と同じ */}
          {n.mine && turn && (
            <span className={`dep-mine ${turn.tier}`} title={`やる順の${turn.no}番目(${TIER_LABELS[turn.tier as TurnTier]})`}>
              あなたの番 <span className="dep-mine-no">{turn.no}</span>
            </span>
          )}
        </span>
      </button>
    );
  };

  return (
    <>
      <div className="page-header">
        <h1 className="view-title">依存図</h1>
        <div className="header-tools">
          <AttentionBell />
        </div>
      </div>
      <div className="deps-toolbar">
        <label className="meta-chip">
          <select value={project} onChange={(e) => setProject(e.target.value)} aria-label="プロジェクト">
            <option value="">プロジェクト: すべて</option>
            {projects.map((p) => (
              <option key={p} value={p}>
                {p === NO_PROJECT ? "プロジェクトなし" : p}
              </option>
            ))}
          </select>
        </label>
        <label className="deps-toggle">
          <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} />
          片付いた連なりも出す
        </label>
        <label className="deps-toggle">
          <input type="checkbox" checked={showSingles} onChange={(e) => toggleSingles(e.target.checked)} />
          単発のタスクも出す
        </label>
        {view && shown > 0 && (
          <span className="deps-summary">
            {view.nodes.length > 0 && (
              <>
                <span className="deps-key blocked">🔒 前提待ち {counts.blocked}</span>
                <span className="deps-key doing">◐ 着手中 {counts.doing}</span>
                <span className="deps-key held">⏳ 待ち {counts.held}</span>
                <span className="deps-key ready">▶ 着手可 {counts.ready}</span>
              </>
            )}
            <span className="deps-key mine">● あなたの番 {ranked.length}</span>
          </span>
        )}
      </div>
      {failed && !graph ? (
        <div className="empty">読み込めませんでした。電波の良い所で開き直してください</div>
      ) : !graph || !laid ? (
        <div className="empty">読み込み中…</div>
      ) : shown === 0 ? (
        <div className="empty deps-empty">
          <p>{showSingles ? "出すタスクがありません。" : "依存関係はまだ登録されていません。"}</p>
          <p>
            業務のAIが「AはBが終わるまで着手できない」と分かった時に登録します。自分で登録する時は、タスク詳細の「前提」に番号を入れてください。
          </p>
          {!showSingles && <p>矢印の無いタスクは、上の「単発のタスクも出す」で出せます。</p>}
        </div>
      ) : (
        <div className={`deps-body ${narrow ? `pane-${pane}` : ""}`}>
        {narrow && (
          <div className="seg-control deps-pane-switch" role="tablist" aria-label="図と一覧の切り替え">
            <button type="button" role="tab" aria-selected={pane === "graph"} className={pane === "graph" ? "on" : ""} onClick={() => choosePane("graph")}>
              図
            </button>
            <button type="button" role="tab" aria-selected={pane === "turns"} className={pane === "turns" ? "on" : ""} onClick={() => choosePane("turns")}>
              {searching ? `探した結果 ${rows.length}件` : `あなたの番 ${rows.length}件`}
            </button>
          </div>
        )}
        <DepsTurns rows={rows} query={query} onQuery={setQuery} searching={searching} onOpen={(id) => openTask(id, undefined, queue)} onLocate={locate} />
        <div
          className="deps-canvas-scroll"
          ref={panRef}
          onClick={(e) => {
            // 掴んで動かした後の click では、選んだカードを外さない
            if (panned.current) {
              e.stopPropagation();
              panned.current = false;
              return;
            }
            setFocus(null);
            // 図の空いた所を押すと、光らせた枠も外す
            setLocated(null);
          }}
          onPointerDown={(e) => {
            // マウスで掴んで、見える範囲を動かす(指はそのままスクロールできる)
            if (e.pointerType !== "mouse" || e.button !== 0 || !panRef.current) return;
            const el = panRef.current;
            const x0 = e.clientX;
            const y0 = e.clientY;
            const sl = el.scrollLeft;
            const st = el.scrollTop;
            panned.current = false;
            const move = (ev: PointerEvent) => {
              const dx = ev.clientX - x0;
              const dy = ev.clientY - y0;
              if (!panned.current && Math.hypot(dx, dy) < 4) return;
              panned.current = true;
              el.classList.add("panning");
              el.scrollLeft = sl - dx;
              el.scrollTop = st - dy;
            };
            const up = () => {
              el.classList.remove("panning");
              window.removeEventListener("pointermove", move);
              window.removeEventListener("pointerup", up);
              // カードの上で離した時の click も抑える(カードの onClick は先に動く)
              setTimeout(() => (panned.current = false), 0);
            };
            window.addEventListener("pointermove", move);
            window.addEventListener("pointerup", up);
          }}
        >
          {/* 矢印の先。線と同じ色にする(終わった前提からの矢印は薄く)。領域ごとの図が、同じ印を使う */}
          <svg className="deps-defs" width="0" height="0" aria-hidden>
            <defs>
              <marker id="dep-head-open" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">
                <path d="M0 0 L10 5 L0 10 z" className="dep-head open" />
              </marker>
              <marker id="dep-head-done" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">
                <path d="M0 0 L10 5 L0 10 z" className="dep-head done" />
              </marker>
            </defs>
          </svg>
          {/* 計画ごとの領域(#638 の続き)。見出しに、計画名・済みの数・あなたの番の数を出す。
              同じ【名前】の、矢印の無い段は、同じ領域の下の段に入れる(同じ計画を、2か所に分けない)。
              同じ計画に、つながっていない連なりが2本ある時は、1つの領域の中に、点線で区切って並べる(#649) */}
          {regions.map((r) => {
            const name = r.chain ? (r.chain.labeled ? `【${r.chain.title}】` : r.chain.title) : "連なり";
            // 見出しと同じ【名前】は、カードから外す(見出しが言っている事を、段ごとに繰り返さない)
            const shown = (n: GraphNode) => (r.chain?.labeled ? withoutPlanLabel(n.title, r.chain.title) : n.title);
            return (
              <section key={r.chain?.key ?? r.parts[0]?.placed[0]?.id} className={`deps-region ${size === SIZE_WIDE ? "wide" : ""}`} aria-label={`計画 ${name}`} data-chain={r.chain?.key}>
                <h2 className="deps-region-title">
                  <span className="deps-region-name">{name}</span>
                  <span className="deps-region-count">
                    {r.chain ? `済み ${r.chain.done}/${r.chain.total} · ` : ""}あなたの番 {r.mine}件
                  </span>
                </h2>
                {r.parts.map((part, at) => {
                  const pos = new Map(part.placed.map((n) => [n.id, n]));
                  return (
                    <Fragment key={part.placed[0]?.id}>
                      {at > 0 && <div className="deps-region-split" aria-hidden />}
                      <div className={`deps-canvas ${size === SIZE_WIDE ? "wide" : ""}`} style={{ width: part.width, height: part.height }}>
                        <svg className="deps-arrows" width={part.width} height={part.height} aria-hidden>
                          {view!.edges.map((e) => {
                            const a = pos.get(e.from);
                            const b = pos.get(e.to);
                            if (!a || !b) return null;
                            const [x1, y1, x2, y2] =
                              dir === "h" ? [a.x + S.w, a.y + S.h / 2, b.x - 2, b.y + S.h / 2] : [a.x + S.w / 2, a.y + S.h, b.x + S.w / 2, b.y - 2];
                            const mid = dir === "h" ? (x2 - x1) / 2 : (y2 - y1) / 2;
                            const d =
                              dir === "h"
                                ? `M${x1},${y1} C${x1 + mid},${y1} ${x2 - mid},${y2} ${x2},${y2}`
                                : `M${x1},${y1} C${x1},${y1 + mid} ${x2},${y2 - mid} ${x2},${y2}`;
                            const done = RESOLVED.includes(a.status);
                            const dim = (lit && !(lit.has(e.from) && lit.has(e.to))) || (searching && !(hits.has(e.from) && hits.has(e.to)));
                            return <path key={`${e.from}-${e.to}`} d={d} className={`dep-edge ${done ? "done" : "open"} ${dim ? "dim" : ""}`} markerEnd={`url(#dep-head-${done ? "done" : "open"})`} />;
                          })}
                        </svg>
                        {part.placed.map((n) => card(n, { left: n.x, top: n.y, width: S.w, height: S.h }, shown(n)))}
                      </div>
                    </Fragment>
                  );
                })}
                {r.rest.length > 0 && (
                  <div className="deps-region-rest" aria-label={`${name} の、矢印の無いタスク`}>
                    <div className="deps-region-rest-title">矢印なし {r.rest.length}件</div>
                    <div className="deps-singles-grid" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${S.w}px, 1fr))` }}>
                      {r.rest.map((n) => card(n, undefined, shown(n)))}
                    </div>
                  </div>
                )}
              </section>
            );
          })}
          {/* 矢印の無い計画(#638): 同じ計画のタスクを、1つの枠で囲む。題名を押すと、親タスクを開く(親子の時) */}
          {view!.groups.map((g) => (
            <section key={g.key} className={`deps-singles deps-group ${size === SIZE_WIDE ? "wide" : ""}`} aria-label={`計画 ${g.title}`} data-plan={g.key}>
              <h2 className="deps-singles-title deps-group-title">
                {g.parentId ? (
                  <button type="button" className="deps-group-open" onClick={() => openTask(g.parentId!)} title="親タスクを開く">
                    {g.parentSeq !== null && <span className="task-id">#{g.parentSeq}</span>} {g.title}
                  </button>
                ) : (
                  <span className="deps-group-name">【{g.title}】</span>
                )}
                <span className="deps-group-count">
                  矢印なし {g.nodes.length}件 · 済み {g.done}/{g.total}
                </span>
              </h2>
              <div className="deps-singles-grid" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${S.w}px, 1fr))` }}>
                {g.nodes.map((n) => card(n, undefined, g.kind === "label" ? stripLabel(n.title) : n.title))}
              </div>
            </section>
          ))}
          {view!.singles.length > 0 && (
            <section className={`deps-singles deps-single-set ${size === SIZE_WIDE ? "wide" : ""}`} aria-label="単発のタスク">
              <h2 className="deps-singles-title">
                単発のタスク(矢印なし) {view!.singles.length}件
                {graph.singles && graph.singles.length >= 200 ? "(新しい方から200件まで)" : ""}
              </h2>
              <div className="deps-singles-grid" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${S.w}px, 1fr))` }}>
                {view!.singles.map((n) => card(n))}
              </div>
            </section>
          )}
        </div>
        </div>
      )}
    </>
  );
}
