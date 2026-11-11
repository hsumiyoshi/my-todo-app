"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import AttentionBell from "./AttentionBell";
import StatusIcon from "./StatusIcon";
import { REFRESH_EVENT } from "./QuickAdd";
import { usePolling } from "./usePolling";
import { openTask } from "./taskActions";
import { actorInfo, STATUS_LABELS } from "./types";
import { PHONE_MQ } from "./phone";

interface GraphNode {
  id: string;
  seq: number | null;
  title: string;
  status: string;
  project: string | null;
  assigneeType: string;
  assigneeId: string | null;
  dueDate: string | null;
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

const RESOLVED = ["done", "archived"];
const NO_PROJECT = "__none__";
/** 「単発のタスクも出す」を端末に覚える鍵(#632) */
const SINGLES_KEY = "todo:deps-singles";

/** 図の寸法。横向き(PC)は前提を左、縦向き(スマホ)は前提を上に置く */
const SIZE = {
  h: { w: 210, h: 80, layerGap: 56, siblingGap: 14, groupGap: 30 },
  v: { w: 160, h: 84, layerGap: 40, siblingGap: 10, groupGap: 36 },
};
/** 広い画面(1280px 以上)の横向き。カードを大きくし、題名を3行まで見せる(210x80px のままだった) */
const SIZE_WIDE = { w: 260, h: 96, layerGap: 64, siblingGap: 16, groupGap: 34 };
type Size = (typeof SIZE)["h"];

interface Placed extends GraphNode {
  x: number;
  y: number;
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

  // 塊は縦に積む(横向きは段が横に伸び、縦向きは段が下に伸びる。どちらも次の塊はその下)
  const placed: Placed[] = [];
  const unitAlong = (dir === "h" ? S.w : S.h) + S.layerGap;
  const unitAcross = (dir === "h" ? S.h : S.w) + S.siblingGap;
  let top = 0;
  let maxW = 0;
  for (const g of groups) {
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
        placed.push({ ...n, x: dir === "h" ? along : across, y: top + (dir === "h" ? across : along) });
      });
    });
    const gw = dir === "h" ? layers.length * unitAlong - S.layerGap : breadth * unitAcross - S.siblingGap;
    const gh = dir === "h" ? breadth * unitAcross - S.siblingGap : layers.length * unitAlong - S.layerGap;
    maxW = Math.max(maxW, gw);
    top += gh + S.groupGap;
  }
  return { placed, width: maxW, height: Math.max(0, top - S.groupGap) };
}

/** 依存図。業務AIが登録した「AはBが終わるまで着手できない」を、前提→後続の矢印で見せる */
export default function DepsView() {
  const router = useRouter();
  const [graph, setGraph] = useState<{ nodes: GraphNode[]; edges: GraphEdge[]; singles?: GraphNode[] } | null>(null);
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

  // 読み込みの連番。切り替えの直後は、前の読み込みが後から返ることがある。最後に出した読み込みの結果だけを使う
  const loadSeq = useRef(0);
  const load = useCallback(async () => {
    if (!singlesRead) return;
    const my = ++loadSeq.current;
    try {
      const query = [showDone ? "all=1" : "", showSingles ? "singles=1" : ""].filter(Boolean).join("&");
      const res = await fetch(`/api/deps${query ? `?${query}` : ""}`);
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
    const set = new Set([...(graph?.nodes ?? []), ...(graph?.singles ?? [])].map((n) => n.project ?? NO_PROJECT));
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
    return { nodes: graph.nodes.filter((n) => used.has(n.id)), edges, singles };
  }, [graph, project, showSingles]);

  const dir = narrow ? "v" : "h";
  const size: Size = dir === "h" && wide ? SIZE_WIDE : SIZE[dir];
  const laid = useMemo(() => (view ? layout(view.nodes, view.edges, dir, size) : null), [view, dir, size]);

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
      mine: [...ns, ...(view?.singles ?? [])].filter((n) => n.mine).length,
    };
  }, [view]);

  const S = size;
  const pos = new Map((laid?.placed ?? []).map((p) => [p.id, p]));
  // 続けて進める並び(#632): あなたの番のカードを、図の並び(前提が先)→ 単発、の順に
  const queue = useMemo(
    () => [...(laid?.placed ?? []), ...(view?.singles ?? [])].filter((n) => n.mine).map((n) => n.id),
    [laid, view]
  );
  const shown = (view?.nodes.length ?? 0) + (view?.singles.length ?? 0);

  /** カード1枚。図の中(場所を指定)と、単発の並び(場所は流し込み)の両方で使う */
  const card = (n: GraphNode, style?: React.CSSProperties) => {
    const resolved = RESOLVED.includes(n.status);
    const state = resolved ? "resolved" : n.blocked ? "blocked" : n.doing ? "doing" : n.held ? "held" : n.ready ? "ready" : "open";
    return (
      <button
        key={n.id}
        type="button"
        className={`dep-node ${state} ${n.mine ? "mine" : ""} ${style ? "" : "single"} ${lit && style && !lit.has(n.id) ? "dim" : ""} ${focus === n.id ? "focus" : ""}`}
        style={style}
        title={n.title}
        onMouseEnter={style ? () => setFocus(n.id) : undefined}
        onMouseLeave={style ? () => setFocus(null) : undefined}
        onClick={(e) => {
          e.stopPropagation();
          // 図を掴んで動かした後の離した指(マウス)では、カードを選ばない
          if (panned.current) return;
          openTask(n.id, undefined, queue);
        }}
      >
        <span className="dep-node-top">
          <StatusIcon status={n.status} size={12} />
          {n.seq !== null && <span className="task-id">#{n.seq}</span>}
          <span className={`dep-state ${state}`}>
            {state === "blocked"
              ? "🔒 前提待ち"
              : state === "doing"
                ? "◐ 着手中"
                : state === "held"
                  ? "⏳ 待ち"
                  : state === "ready"
                    ? "▶ 着手可"
                    : state === "resolved"
                      ? STATUS_LABELS[n.status]
                      : ""}
          </span>
          {n.waiting > 0 && (
            <span className="dep-waiting" title="これが終わるのを待っているタスクの数(間接も含む)">
              {n.waiting}件が待つ
            </span>
          )}
        </span>
        <span className="dep-node-title">{n.title}</span>
        <span className="dep-node-foot">
          <span className="dep-node-who">
            {n.assigneeType === "ai" ? (n.assigneeId ? actorInfo(`ai:${n.assigneeId}`).label : "AI") : "自分"}
            {n.project && project === "" ? ` · ${n.project}` : ""}
            {n.dueDate && !resolved ? ` · 締切 ${Number(n.dueDate.slice(5, 7))}/${Number(n.dueDate.slice(8, 10))}` : ""}
          </span>
          {/* 開く前に、自分が動く番のカードが分かるようにする(#632。番かどうかを確かめるために、カードを次々に開いていた) */}
          {n.mine && <span className="dep-mine">あなたの番</span>}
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
            <span className="deps-key mine">● あなたの番 {counts.mine}</span>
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
          {view!.nodes.length > 0 && (
          <div className={`deps-canvas ${size === SIZE_WIDE ? "wide" : ""}`} style={{ width: laid.width, height: laid.height }}>
            <svg className="deps-arrows" width={laid.width} height={laid.height} aria-hidden>
              <defs>
                {/* 矢印の先は、線と同じ色にする(終わった前提からの矢印は薄く) */}
                <marker id="dep-head-open" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">
                  <path d="M0 0 L10 5 L0 10 z" className="dep-head open" />
                </marker>
                <marker id="dep-head-done" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">
                  <path d="M0 0 L10 5 L0 10 z" className="dep-head done" />
                </marker>
              </defs>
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
                const dim = lit && !(lit.has(e.from) && lit.has(e.to));
                return <path key={`${e.from}-${e.to}`} d={d} className={`dep-edge ${done ? "done" : "open"} ${dim ? "dim" : ""}`} markerEnd={`url(#dep-head-${done ? "done" : "open"})`} />;
              })}
            </svg>
            {laid.placed.map((n) => card(n, { left: n.x, top: n.y, width: S.w, height: S.h }))}
          </div>
          )}
          {view!.singles.length > 0 && (
            <section className={`deps-singles ${size === SIZE_WIDE ? "wide" : ""}`} aria-label="単発のタスク">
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
      )}
    </>
  );
}
