/** 声で頼まれた直しを、地図の下書きに当てる(#1923)。データベースには書かない。1つでも出来なければ、ここで断る */
import { ValidationError } from "../tasks";
import { bare, below, type Branch, type Branches, branchOf, clean, isLive, kindCode, kindName, LINK_NAME_MAX, linkOf, MAX_BRANCHES, type MindMap, newId, nextN, quote, TEXT_MAX, treeOf, word } from "./model";
import { spoken, tagsOf, taskFrom, tasksIn, untag } from "./places";

export const DO = ["add", "text", "move", "remove", "set", "undo", "redo", "new_map"] as const;
export interface Op {
  do: (typeof DO)[number];
  n?: number;
  /** その枝の今の字。番号の聞き違いを止める */
  was?: string;
  /** 親の番号か、同じ頼みの中で足した枝の ref。null は「どこにもつながない」 */
  under?: number | string | null;
  after?: number | string | null;
  text?: string;
  kind?: string;
  /** https の住所か、タスクの番号(#12) */
  link?: string;
  link_name?: string;
  fold?: boolean;
  ref?: string;
}
/** した事の1つ。文と、まとめて言う時の種類と番号 */
interface Did {
  kind: "add" | "text" | "move" | "remove" | "set";
  text: string;
  ns: number[];
}

/** 声で変える欄。戻す・やり直す時も、この欄だけを書く */
export const FIELDS = ["t", "p", "o", "x", "y", "kd", "ln", "lt", "c", "d"] as const;
/** 値が無い時に書く物。ページは重ね書きで保存するので、欄を消すと前の値が残る */
export const EMPTY: Record<(typeof FIELDS)[number], unknown> = { t: "", p: null, o: 0, x: null, y: null, kd: "", ln: "", lt: "", c: 0, d: 0 };
/** 欄が同じか。無い・空・0 は、同じと見る(ページと同じ) */
export const sameField = (a: Branch, b: Branch, f: string): boolean => JSON.stringify(a[f] || 0) === JSON.stringify(b[f] || 0);

export class Draft {
  readonly nodes: Branches;
  private readonly refs = new Map<string, string>();
  readonly did: Did[] = [];

  constructor(
    private readonly base: MindMap,
    private readonly now: number
  ) {
    this.nodes = new Map(base.nodes);
  }

  private put(id: string, over: Partial<Branch>) {
    this.nodes.set(id, { ...this.nodes.get(id)!, ...over });
  }
  private tree() {
    return treeOf({ top: this.base.top, nodes: this.nodes });
  }
  /** 番号か ref から枝 */
  private spot(v: number | string): string {
    const ref = typeof v === "string" ? this.refs.get(v) : undefined;
    if (ref && isLive(this.nodes.get(ref))) return ref;
    const n = typeof v === "number" ? v : /^\s*(\d+)\s*番?\s*$/.exec(v)?.[1];
    if (n === undefined) throw new ValidationError(`「${v}」という枝は、この頼みの中に有りません`);
    return branchOf(this.nodes, Number(n));
  }
  /** 直す枝。今の字(was)が違えば断る。同じ頼みの中で先に字を直した枝は、前の字でも通す */
  private target(op: Op): string {
    if (op.n === undefined) throw new ValidationError("どの枝かが有りません。n に番号を書いてください");
    const id = branchOf(this.nodes, op.n);
    const b = this.nodes.get(id)!;
    const old = this.base.nodes.get(id);
    const was = bare(op.was ?? "");
    if (!was) throw new ValidationError(`${b.n}番を直す時は、was に今の字を書いてください。${b.n}番は、いま${quote(word(b), 60)}です`);
    if (![b, old].some((x) => x && bare(word(x)).includes(was))) throw new ValidationError(`${b.n}番は、いま${quote(word(b), 60)}です`);
    return id;
  }
  private notRoot(id: string, what: string) {
    if (id === this.base.top.root) throw new ValidationError(`まん中の枝は、${what}`);
  }

  /** 親の下の、どこに入れるか。after が無ければ最後。間が詰まっている時は、きょうだいの順を振り直す */
  private place(parent: string, after: string | undefined, moving?: string): number {
    const sibs = (this.tree().kids.get(parent) ?? []).filter((k) => k !== moving);
    const end = Math.max(0, ...sibs.map((k) => this.nodes.get(k)!.o)) + 1;
    if (!after) return end;
    const i = sibs.indexOf(after);
    if (i < 0 || i === sibs.length - 1) return end;
    const a = this.nodes.get(after)!.o;
    const b = this.nodes.get(sibs[i + 1])!.o;
    const mid = (a + b) / 2;
    if (a < mid && mid < b) return mid;
    sibs.forEach((k, j) => this.put(k, { o: j <= i ? j + 1 : j + 2 }));
    return i + 2;
  }
  /** 行き先。after だけの時は、after と同じ親の下 */
  private goal(op: Op): { parent: string | null; after?: string } {
    const after = op.after === undefined || op.after === null ? undefined : this.spot(op.after);
    if (after === this.base.top.root) throw new ValidationError("まん中の枝の隣には、置けません");
    const own = after && this.nodes.get(after)!.p;
    const home = own && isLive(this.nodes.get(own)) ? own : null;
    const parent = op.under === undefined ? home : op.under === null ? null : this.spot(op.under);
    if (after && home !== parent) throw new ValidationError(`${this.nodes.get(after)!.n}番は、${parent ? `${this.nodes.get(parent)!.n}番のすぐ下に有りません` : "離れた枝では有りません"}`);
    return { parent, after: parent ? after : undefined };
  }
  /** 畳んだ親は開く(足した枝・移した枝が、画面で隠れない) */
  private open(parent: string) {
    if (this.nodes.get(parent)!.c) this.put(parent, { c: 0 });
  }
  private where(parent: string | null, after: string | undefined): string {
    if (after) return `${this.nodes.get(after)!.n}番の次`;
    return parent ? `${this.nodes.get(parent)!.n}番の下` : "";
  }
  private words(raw: string | undefined): string {
    const t = clean(raw, Infinity);
    if (!t) throw new ValidationError("text に、枝の字を書いてください");
    if (t.length > TEXT_MAX) throw new ValidationError(`1つの枝は${TEXT_MAX}字までです`);
    return t;
  }

  private add(op: Op) {
    const t = this.words(op.text);
    const kd = kindCode(op.kind ?? "");
    const { parent, after } = this.goal(op);
    if (this.nodes.size >= MAX_BRANCHES) throw new ValidationError(`1枚の地図に入るのは、消した枝も入れて${MAX_BRANCHES}本までです。新しい地図を作ってください`);
    const id = newId("b", this.now);
    const n = nextN(this.nodes);
    const o = parent ? this.place(parent, after) : 0;
    this.nodes.set(id, { n, t, p: parent, o, by: "ai", x: null, y: null, c: 0, d: 0, ...(kd ? { kd } : {}), u: 0 });
    if (parent) this.open(parent);
    if (op.ref) {
      if (this.refs.has(op.ref)) throw new ValidationError(`ref「${op.ref}」が2つ有ります`);
      this.refs.set(op.ref, id);
    }
    const link = this.link(id, op);
    this.did.push({ kind: "add", ns: [n], text: `${this.where(parent, after) || "離れた所"}に、${n}番${quote(t)}${kd ? `(${kindName(kd)})` : ""}を足しました${link && `。同じ枝${link}`}` });
  }
  private text(op: Op) {
    const id = this.target(op);
    const t = this.words(op.text);
    // 字を言い直しても、付いたタスクは残す(ページと同じ)。タスクは、字の中の番号で付いている
    const kept = tagsOf(t).length ? [] : tasksIn(this.nodes.get(id)!.t);
    this.put(id, { t: this.words([t, ...kept.map((k) => `#${k.seq}`)].join(" ")) });
    this.did.push({ kind: "text", ns: [op.n!], text: `${op.n}番を、${quote(t, 40)}に直しました` });
  }
  /**
   * リンクかタスクを、付ける・外す(#1932)。した事の続きの文を返す(頼まれていなければ空)。
   * タスクは、字の後ろに番号で付ける。ページが、題名と状態を出す。リンクの欄は、ほかのページのために空けておく
   */
  private link(id: string, op: Op): string {
    const b = this.nodes.get(id)!;
    const name = clean(op.link_name, LINK_NAME_MAX);
    if (op.link === undefined) {
      if (op.link_name === undefined) return "";
      if (!b.ln) throw new ValidationError(`${b.n}番には、リンクが付いていません。link に住所を書いてください`);
      this.put(id, { lt: name });
      return name ? `のリンクの名前を、${quote(name)}にしました` : "のリンクの名前を外しました";
    }
    if (!op.link.trim()) {
      const tasks = tasksIn(b.t);
      if (b.ln || !tasks.length) {
        this.put(id, { ln: "", lt: "" });
        return "のリンクを外しました";
      }
      const t = untag(b.t, tasks.map((k) => k.seq));
      this.put(id, { t: t || (b.im ? "" : tasks[0].title) });
      return `から、タスク${tasks.map((k) => quote(k.title)).join("と")}を外しました`;
    }
    const task = taskFrom(op.link);
    if (task === undefined) throw new ValidationError(`${op.link.trim()} というタスクは有りません`);
    if (task) {
      if (!tagsOf(b.t).includes(task.seq)) this.put(id, { t: this.words(`${b.t} #${task.seq}`) });
      return `に、タスク${quote(task.title)}を付けました`;
    }
    this.put(id, { ln: linkOf(op.link), lt: name });
    return name ? `に、リンク${quote(name)}を付けました` : "にリンクを付けました";
  }
  private move(op: Op) {
    const id = this.target(op);
    this.notRoot(id, "移せません");
    if (op.under === undefined && (op.after === undefined || op.after === null)) throw new ValidationError("移す先が有りません。under に番号を書いてください(離す時は null)");
    const { parent, after } = this.goal(op);
    if (after === id || (parent && (parent === id || below(this.tree(), id).includes(parent)))) throw new ValidationError(`${op.n}番は、自分の下や隣へは移せません`);
    const name = `${op.n}番${quote(spoken(this.nodes.get(id)!))}`;
    if (!parent) {
      this.put(id, { p: null, o: 0, x: null, y: null });
      this.did.push({ kind: "move", ns: [op.n!], text: `${name}を、どこにもつながない枝にしました` });
      return;
    }
    const o = this.place(parent, after, id);
    this.put(id, { p: parent, o, x: null, y: null });
    this.open(parent);
    this.did.push({ kind: "move", ns: [op.n!], text: `${name}を、${this.where(parent, after)}へ移しました` });
  }
  private remove(op: Op) {
    // 親を消して先に消えた枝は、同じ頼みの中で「消す」と言われても断らない
    const same = [...this.nodes].filter(([, b]) => b.n === op.n);
    if (!same.some(([, b]) => isLive(b)) && same.some(([id]) => isLive(this.base.nodes.get(id)))) return;
    const id = this.target(op);
    this.notRoot(id, "消せません");
    const ids = [id, ...below(this.tree(), id)];
    const name = `${op.n}番${quote(spoken(this.nodes.get(id)!))}`;
    for (const k of ids) this.put(k, { d: 1 });
    this.did.push({ kind: "remove", ns: ids.map((k) => this.nodes.get(k)!.n), text: `${name}${ids.length > 1 ? `と、その下の${ids.length - 1}本` : ""}を消しました` });
  }
  private set(op: Op) {
    const id = this.target(op);
    const name = quote(spoken(this.nodes.get(id)!));
    const said: string[] = [];
    if (op.kind !== undefined) {
      const kd = kindCode(op.kind);
      if (kd) this.notRoot(id, "種類を付けられません");
      this.put(id, { kd });
      said.push(kd ? `を、${kindName(kd)}にしました` : "の種類を外しました");
    }
    const link = this.link(id, op);
    if (link) said.push(link);
    if (op.fold !== undefined) {
      this.put(id, { c: op.fold ? 1 : 0 });
      said.push(op.fold ? "を畳みました" : "を開きました");
    }
    if (!said.length) throw new ValidationError("set は、kind・link・fold のどれかを書いてください");
    this.did.push({ kind: "set", ns: [op.n!], text: `${op.n}番${name}${said.join("。同じ枝")}` });
  }

  apply(ops: Op[]) {
    for (const op of ops) {
      if (op.do === "undo" || op.do === "redo" || op.do === "new_map") throw new ValidationError(`${op.do} は、1つだけで送ってください`);
      this[op.do](op);
    }
  }

  /** 前と中身が違う枝だけ */
  changed(): Branches {
    return new Map(
      [...this.nodes].filter(([id, b]) => {
        const was = this.base.nodes.get(id);
        return was ? FIELDS.some((f) => !sameField(was, b, f)) : isLive(b);
      })
    );
  }
  /** 消える枝の数と、読み上げる文 */
  removing(): { count: number; say: string } {
    const count = [...this.nodes].filter(([id, b]) => !isLive(b) && isLive(this.base.nodes.get(id))).length;
    const list = this.did.filter((d) => d.kind === "remove").map((d) => d.text.replace(/を消しました$/, ""));
    return { count, say: `${list.join("、")}を消します${list.length > 1 ? `(合わせて${count}本)` : ""}` };
  }
}

/** まとめて言う時の文 */
const SUM: Record<Did["kind"], string> = { add: "本を足しました", text: "本の字を直しました", move: "本を移しました", remove: "本を消しました", set: "本の種類などを変えました" };
/** これより多い直しは、数と番号の範囲だけを返す */
const EACH_MAX = 5;

/** した事を、声で返せる文にする */
export function sayDid(did: Did[]): string {
  if (did.length <= EACH_MAX) return did.map((d) => d.text).join("。");
  return (Object.keys(SUM) as Did["kind"][])
    .flatMap((kind) => {
      const ns = [...new Set(did.filter((d) => d.kind === kind).flatMap((d) => d.ns))].sort((a, b) => a - b);
      if (!ns.length) return [];
      const [first, last] = [ns[0], ns.at(-1)!];
      const range = ns.length === 1 ? `${first}番` : `${first}番から${last}番${last - first === ns.length - 1 ? "" : "の間"}`;
      return [`${ns.length}${SUM[kind]}(${range})`];
    })
    .join("。");
}
