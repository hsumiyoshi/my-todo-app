/**
 * #1923: 人間が、歩きながら声で話すだけで、自分の枝の地図を読み書きできるようにする道具4つ。
 * 地図のページは my-todo の外にあるので、受け渡しの決まりどおりに動く小さなまね(Page)を置いて、両方を突き合わせる。地図は作り物
 */
import "./setup";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { POST as mcpRoute } from "../app/api/mcp/route";
import { getDb } from "../lib/db";
import type { Op } from "../lib/mind/draft";
import { editMap } from "../lib/mind/edit";
import { bare, type Branch, isId, kindCode, linkOf, treeOf } from "../lib/mind/model";
import { listMindMaps, readMap } from "../lib/mind/read";
import { loadMap } from "../lib/mind/store";
import { type SyncInput, syncMaps } from "../lib/mind/sync";

let clock = 0;
/** 1回ごとに30秒進む時計。「20秒以内の同じ頼み」に当たらないようにする */
const now = () => (clock += 30_000);
beforeEach(() => {
  clock = Date.UTC(2031, 1, 3);
  for (const t of ["mind_maps", "mind_nodes", "mind_edits", "mind_devs", "meta"]) getDb().run(sql.raw(`DELETE FROM ${t}`));
});

type Nodes = Record<string, Branch>;
type Full = Extract<ReturnType<typeof syncMaps>["maps"][number], { rev: number }>;
const b = (n: number, t: string, p: string | null, over: Partial<Branch> = {}): Branch => ({ n, t, p, o: n, x: null, y: null, c: 0, d: 0, by: "me", u: 1000 + n, ut: 1000 + n, ...over });
const ROBO: Nodes = {
  b1: b(1, "ロボット", null),
  b2: b(2, "腕", "b1", { kd: "i" }),
  b3: b(3, "足", "b1"),
  b4: b(4, "手首", "b2"),
  b5: b(5, "指", "b4"),
  b6: b(6, "車輪", "b3"),
  b7: b(7, "電池", "b1"),
  b8: b(8, "現場", "b1", { kd: "q" }),
};
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const top = (name: string, root = "b1", gone = 0) => ({ name, root, made: 5, gone });
const sync = (maps: Record<string, unknown>[], over: Partial<SyncInput> = {}) => syncMaps({ v: 1, dev: "dA", cur: "m1", sel: 8, maps, ...over }, now());
/** 見本の地図を入れ、ページが覚える rev を返す */
function seed(nodes: Nodes = ROBO): number {
  const r = sync([{ id: "m1", rev: 0, top: top("ロボット"), nodes: copy(nodes) }]);
  return (r.maps[0] as Full).rev;
}
const edit = (ops: Op[], over: { map?: string; confirm?: string } = {}) => editMap({ ops, said: "お願い", ...over }, now());
const at = (n: number) => [...loadMap("m1")!.nodes.values()].find((x) => x.n === n)!;
const no = (ops: Op[], msg: RegExp, over: { map?: string; confirm?: string } = {}) => {
  const was = JSON.stringify(getDb().all(sql`SELECT * FROM mind_nodes ORDER BY map_id, id`));
  assert.throws(() => edit(ops, over), msg);
  assert.equal(JSON.stringify(getDb().all(sql`SELECT * FROM mind_nodes ORDER BY map_id, id`)), was, "何も変わらない");
};

// ---------------------------------------------------------------- 依頼の「確かめ方」1〜5

test("確かめ方1: ページから入れた地図を、番号つきの字下げで読める", () => {
  seed();
  assert.equal(
    readMap({}),
    ["『ロボット』8本・画面で8番『現場』を選んでいる", "1 ロボット", "  2 腕［案］", "    4 手首（下に1本）", "  3 足", "    6 車輪", "  7 電池", "  8 現場［問い］", "地図の id: m1"].join("\n")
  );
  assert.equal(listMindMaps(), "1. 『ロボット』8本・いま画面で開いている・8番『現場』を選んでいる(id: m1)");
});

test("確かめ方2: 足す・字を直す・移す・消す・種類を1回で頼むと、次の返事に、変わった枝だけが入る", () => {
  const rev = seed();
  const said = edit([
    { do: "add", under: 7, text: "倉庫", kind: "事実" },
    { do: "text", n: 3, was: "足", text: "脚" },
    { do: "move", n: 6, was: "車輪", under: 2 },
    { do: "remove", n: 5, was: "指" },
    { do: "set", n: 8, was: "現場", kind: "やる事" },
  ]);
  assert.equal(said, "『ロボット』で、7番の下に、9番『倉庫』(事実)を足しました。3番を、『脚』に直しました。6番『車輪』を、2番の下へ移しました。5番『指』を消しました。8番『現場』を、やる事にしました\n地図の id: m1");
  const [m] = sync([{ id: "m1", rev }]).maps as Full[];
  assert.deepEqual(Object.values(m.nodes).map((x) => [x.n, x.t, x.kd ?? "", x.d]).sort(), [[3, "脚", "", 0], [5, "指", "", 1], [6, "車輪", "", 0], [8, "現場", "t", 0], [9, "倉庫", "f", 0]]);
  assert.deepEqual([m.more, m.kept, m.full, m.rev > rev], [false, [], false, true]);
  assert.ok(Object.values(m.nodes).every((x) => !("r" in x)), "r は my-todo だけの欄");
  assert.deepEqual(sync([{ id: "m1", rev: m.rev }]).maps, [], "受け取った後は、何も返さない");
});

test("確かめ方3: ページが知らないまま同じ枝の種類を変えて送っても、声の字は消えない", () => {
  const rev = seed();
  edit([{ do: "text", n: 3, was: "足", text: "脚" }]);
  const [m] = sync([{ id: "m1", rev, nodes: { b3: { ...ROBO.b3, kd: "w", u: clock + 99_999 } } }]).maps as Full[];
  assert.deepEqual([m.kept, m.nodes.b3.t, m.nodes.b3.kd ?? ""], [["b3"], "脚", ""], "u が大きくても、知らない直しは上書きしない");
  // ページが欄ごとに合わせて、新しい rev で送り直す
  const again = sync([{ id: "m1", rev: m.rev, nodes: { b3: { ...m.nodes.b3, kd: "w", u: m.nodes.b3.u + 1 } } }]).maps as Full[];
  assert.deepEqual([again[0].kept, again[0].nodes, at(3).t, at(3).kd], [[], {}, "脚", "w"]);
});

test("確かめ方4: 5本以上が消える時は、先に本数を訊く。印を付けると消え、戻すと全部戻る", () => {
  seed();
  edit([{ do: "add", under: 2, text: "ひじ" }]);
  const ops: Op[] = [{ do: "remove", n: 2, was: "腕" }];
  assert.match(edit(ops), /2番『腕』と、その下の3本を消しました/, "4本までは、そのまま消す");
  edit([{ do: "undo" }]);
  edit([{ do: "add", under: 2, text: "肩" }]);
  const ask = edit(ops);
  assert.match(ask, /^まだ何も変えていません。次の文を声で言い、人間の答えを待ってください:「2番『腕』と、その下の4本を消します。いいですか」/);
  assert.equal(at(2).d, 0);
  const confirm = /confirm「(c\w+)」/.exec(ask)![1];
  assert.match(edit(ops, { confirm }), /2番『腕』と、その下の4本を消しました/);
  assert.deepEqual([2, 4, 5, 9, 10].map((n) => at(n).d), [1, 1, 1, 1, 1]);
  assert.match(edit([{ do: "undo" }]), /^『ロボット』で、「2番『腕』と、その下の4本を消しました」を戻しました\n/);
  assert.deepEqual([2, 4, 5, 9, 10].map((n) => at(n).d), [0, 0, 0, 0, 0]);
  assert.match(edit([{ do: "redo" }]), /やり直しました/);
  assert.equal(at(5).d, 1);
});

test("確かめ方5: 1つでも出来ない事が混ざった頼みは、何も変わらない", () => {
  const rev = seed();
  no([{ do: "add", under: 7, text: "倉庫" }, { do: "text", n: 12, was: "箱", text: "箱2" }], /^Error: 12番は有りません。何も変えていません$/);
  assert.deepEqual(sync([{ id: "m1", rev }]).maps, []);
});

// ---------------------------------------------------------------- 声で直す

test("番号と字が合わない時は直さず、いまの字を返す。was は一部でもよい・書き忘れも断る", () => {
  seed();
  no([{ do: "remove", n: 7, was: "車輪" }], /^Error: 7番は、いま『電池』です。何も変えていません$/);
  no([{ do: "set", n: 7, kind: "案" }], /was に今の字を書いてください。7番は、いま『電池』です/);
  no([{ do: "set", n: 7, was: "「」", kind: "案" }], /was に今の字/);
  no([{ do: "move", was: "電池", under: 2 }], /n に番号を書いてください/);
  edit([{ do: "set", n: 1, was: "ロボ", link: "https://example.com/a" }]);
  assert.equal(at(1).ln, "https://example.com/a");
  // 同じ頼みの中で字を直した枝は、前の字でも、新しい字でも通す
  edit([{ do: "text", n: 7, was: "電池", text: "バッテリー" }, { do: "set", n: 7, was: "電池", kind: "案" }, { do: "set", n: 7, was: "バッテリー", fold: true }]);
  assert.deepEqual([at(7).t, at(7).kd, at(7).c], ["バッテリー", "i", 1]);
});

test("まん中の枝は、消せない・移せない・種類を付けられない。自分の下へも移せない", () => {
  seed();
  no([{ do: "remove", n: 1, was: "ロボット" }], /まん中の枝は、消せません/);
  no([{ do: "move", n: 1, was: "ロボット", under: 2 }], /まん中の枝は、移せません/);
  no([{ do: "set", n: 1, was: "ロボット", kind: "案" }], /まん中の枝は、種類を付けられません/);
  no([{ do: "move", n: 2, was: "腕", under: 5 }], /2番は、自分の下や隣へは移せません/);
  no([{ do: "move", n: 2, was: "腕", under: 2 }], /自分の下や隣へは/);
  no([{ do: "move", n: 2, was: "腕", after: 2 }], /自分の下や隣へは/);
  no([{ do: "move", n: 2, was: "腕" }], /移す先が有りません/);
  no([{ do: "add", after: 1, text: "箱" }], /まん中の枝の隣には/);
  no([{ do: "set", n: 2, was: "腕" }], /kind・link・fold のどれか/);
  // まん中の字を直すと、地図の名前も変わる
  edit([{ do: "text", n: 1, was: "ロボット", text: "小さなロボット" }]);
  assert.equal(loadMap("m1")!.top.name, "小さなロボット");
});

test("同じ番号が2本有る時は直さず、両方の字を返す", () => {
  seed({ ...ROBO, b9: b(7, "ねじ", "b3") });
  no([{ do: "set", n: 7, was: "電池", kind: "案" }], /7番は2本有ります\(『電池』と『ねじ』\)/);
  no([{ do: "add", under: 7, text: "箱" }], /7番は2本有ります/);
  assert.throws(() => readMap({ under: 7 }), /7番は2本有ります/);
});

test("足す場所: ref でつなぐ・畳んだ親は開く・親が無ければ離れた枝・番号は消した枝の次", () => {
  seed({ ...ROBO, b9: b(20, "消した枝", "b1", { d: 1 }), b7: { ...ROBO.b7, c: 1 } });
  assert.match(edit([{ do: "add", under: 7, text: " 倉庫\n A ", ref: "a" }, { do: "add", under: "a", text: "棚", ref: "b" }, { do: "add", text: "思いつき" }, { do: "add", under: "7番", after: "a", text: "箱" }]), /7番の下に、21番『倉庫 A』を足しました。21番の下に、22番『棚』を足しました。離れた所に、23番『思いつき』を足しました。21番の次に、24番『箱』を足しました/);
  assert.deepEqual([at(7).c, at(23).p, at(23).x, at(22).p === idOf(21), at(21).by], [0, null, null, true, "ai"]);
  no([{ do: "add", under: "z", text: "箱" }], /「z」という枝は、この頼みの中に有りません/);
  no([{ do: "add", under: 7, text: "x", ref: "a" }, { do: "add", under: 7, text: "y", ref: "a" }], /ref「a」が2つ/);
  no([{ do: "add", under: 7, text: "  " }], /枝の字を書いてください/);
  no([{ do: "add", under: 7, text: "あ".repeat(1001) }], /1000字まで/);
  no([{ do: "add", under: 7, text: "x", kind: "色" }], /種類「色」は有りません。使えるのは、問い・案・事実・決めた事・やる事・気になる事・人や物です/);
  no([{ do: "add", under: 7, text: "x", link: "http://example.com" }], /https:\/\/ で始まる住所だけ/);
});
const idOf = (n: number) => [...loadMap("m1")!.nodes].find(([, x]) => x.n === n)![0];
const kids = (id: string) => {
  const m = loadMap("m1")!;
  return treeOf(m).kids.get(id)!.map((k) => m.nodes.get(k)!.n);
};

test("並び: after の次に入る。間が詰まったら振り直す。親が違う after は断る", () => {
  seed();
  edit([{ do: "add", under: 1, after: 2, text: "肩" }]);
  assert.deepEqual(kids("b1"), [2, 9, 3, 7, 8]);
  assert.equal(at(9).o, 2.5);
  edit([{ do: "add", after: 8, text: "最後" }, { do: "move", n: 8, was: "現場", after: 2 }]);
  assert.deepEqual(kids("b1"), [2, 8, 9, 3, 7, 10]);
  // 2つの端末で同じ順が付いた時
  for (const t of ["mind_maps", "mind_nodes"]) getDb().run(sql.raw(`DELETE FROM ${t}`));
  seed({ ...ROBO, b3: { ...ROBO.b3, o: 2 }, b7: { ...ROBO.b7, o: 2 } });
  edit([{ do: "add", after: 2, text: "間" }]);
  assert.deepEqual(kids("b1"), [2, 9, 3, 7, 8]);
  no([{ do: "move", n: 7, was: "電池", under: 3, after: 4 }], /4番は、3番のすぐ下に有りません/);
  no([{ do: "move", n: 7, was: "電池", under: null, after: 4 }], /4番は、離れた枝では有りません/);
  assert.match(edit([{ do: "move", n: 7, was: "電池", under: null }]), /7番『電池』を、どこにもつながない枝にしました/);
  assert.equal(at(7).p, null);
});

test("移す: 後ろに付き、畳んだ親は開く。離れた枝の置き場所は消える", () => {
  seed({ ...ROBO, b3: { ...ROBO.b3, c: 1 }, b7: { ...ROBO.b7, p: null, x: 40, y: 50 } });
  edit([{ do: "move", n: 7, was: "電池", under: 3 }]);
  assert.deepEqual([kids("b3"), at(3).c, at(7).x, at(7).y], [[6, 7], 0, null, null]);
});

test("消す: 親と子を一緒に頼んでも断らない。合わせた本数で確かめる", () => {
  seed();
  assert.match(edit([{ do: "remove", n: 2, was: "腕" }, { do: "remove", n: 4, was: "手首" }]), /2番『腕』と、その下の2本を消しました\n/);
  edit([{ do: "undo" }]);
  const ask = edit([{ do: "remove", n: 2, was: "腕" }, { do: "remove", n: 3, was: "足" }]);
  assert.match(ask, /「2番『腕』と、その下の2本、3番『足』と、その下の1本を消します\(合わせて5本\)。いいですか」/);
});

test("確かめの印: 5分・地図が変わった・別の頼み・違う印では使えず、数え直す", () => {
  seed({ ...ROBO, b9: b(9, "肩", "b2"), b10: b(10, "ひじ", "b2") });
  const ops: Op[] = [{ do: "remove", n: 2, was: "腕" }];
  const t0 = now();
  const token = (s: string) => /confirm「(c\w+)」/.exec(s)![1];
  const call = (o: Op[], confirm: string | undefined, ms: number) => editMap({ ops: o, said: "消して", confirm }, t0 + ms);
  const first = token(call(ops, undefined, 0));
  assert.match(call(ops, "cちがう", 1000), /数え直しました。次の文を/);
  const second = token(call(ops, undefined, 2000));
  assert.notEqual(first, second);
  assert.match(call(ops, first, 3000), /数え直しました/, "前の印は使えない");
  const third = token(call(ops, undefined, 4000));
  assert.match(call([...ops, { do: "remove", n: 7, was: "電池" }], third, 5000), /数え直しました/, "別の頼みには使えない");
  const fourth = token(call(ops, undefined, 6000));
  assert.match(call(ops, fourth, 6000 + 300_001), /数え直しました/, "5分を過ぎた");
  const fifth = token(call(ops, undefined, 400_000));
  call([{ do: "add", under: 2, text: "爪" }], undefined, 401_000);
  assert.match(call(ops, fifth, 402_000), /その下の5本/, "地図が変わったら、数え直す");
  const sixth = token(call(ops, undefined, 403_000));
  assert.match(call(ops, sixth, 403_000 + 300_000), /その下の5本を消しました/);
});

test("同じ頼みが20秒以内に2回来たら、2回目は行わず、同じ返事をする", () => {
  seed();
  const ops: Op[] = [{ do: "add", under: 7, text: "倉庫" }];
  const t0 = now();
  const call = (ms: number, o = ops) => editMap({ ops: o, said: "足して" }, t0 + ms);
  const one = call(0);
  assert.equal(call(19_999), one);
  assert.equal(loadMap("m1")!.nodes.size, 9);
  assert.match(call(20_000), /10番『倉庫』/, "20秒たてば、ふつうに足す");
  // 間に地図が変わっていれば、ふつうに行う
  call(21_000, [{ do: "text", n: 3, was: "足", text: "脚" }]);
  assert.match(call(22_000), /11番『倉庫』/);
  // 戻してから、もう一度頼まれた時も、ふつうに行う
  call(23_000, [{ do: "undo" }]);
  assert.match(call(24_000), /12番『倉庫』/);
  call(25_000, [{ do: "undo" }]);
  call(26_000, [{ do: "redo" }]);
  assert.match(call(27_000), /13番『倉庫』/);
});

test("まとめて6個以上の時は、数と番号の範囲だけを返す", () => {
  seed();
  const add = (k: number): Op[] => Array.from({ length: k }, (_, i) => ({ do: "add", under: 7, text: `箱${i}` }));
  assert.match(edit(add(5)), /9番『箱0』を足しました。/);
  assert.equal(edit([...add(6), { do: "text", n: 2, was: "腕", text: "うで" }, { do: "text", n: 7, was: "電池", text: "電源" }, { do: "remove", n: 6, was: "車輪" }]), "『ロボット』で、6本を足しました(14番から19番)。2本の字を直しました(2番から7番の間)。1本を消しました(6番)\n地図の id: m1");
  no([], /1〜50個/);
  no(add(51), /1〜50個/);
  no([{ do: "undo" }, { do: "add", text: "x" }], /undo は、1つだけで/);
});

test("もうその形なら何も変えず、戻せる回数にも数えない", () => {
  seed();
  assert.match(edit([{ do: "set", n: 2, was: "腕", kind: "案" }]), /もうその形です。何も変えていません/);
  assert.throws(() => edit([{ do: "undo" }]), /声で直した地図が、まだ有りません/);
});

// ---------------------------------------------------------------- 戻す・やり直す

test("戻す: 足した枝は消した枝になり、前に無かった種類とリンクは、空の字で書く", () => {
  const rev = seed();
  edit([{ do: "add", under: 7, text: "倉庫" }, { do: "set", n: 3, was: "足", kind: "気になる", link: "https://example.com/b" }]);
  edit([{ do: "undo" }]);
  const [m] = sync([{ id: "m1", rev }]).maps as Full[];
  assert.deepEqual([m.nodes.b3.kd, m.nodes.b3.ln], ["", ""]);
  assert.deepEqual([at(9).d, at(9).t], [1, "倉庫"]);
  edit([{ do: "redo" }]);
  assert.deepEqual([at(9).d, at(3).kd, at(3).ln], [0, "w", "https://example.com/b"]);
  no([{ do: "redo" }], /やり直せる物が有りません/);
});

test("戻す: 同じ枝を続けて直した時は、1回ずつ前へ戻る。新しく直すと、やり直せない", () => {
  seed();
  for (const [was, text] of [["足", "脚"], ["脚", "あし"], ["あし", "レッグ"]]) edit([{ do: "text", n: 3, was, text }]);
  const back = (w: "undo" | "redo") => {
    edit([{ do: w }]);
    return at(3).t;
  };
  assert.deepEqual([back("undo"), back("undo"), back("redo"), back("undo"), back("undo")], ["あし", "脚", "あし", "脚", "足"]);
  no([{ do: "undo" }], /戻せる物が、もう有りません/);
  assert.equal(back("redo"), "脚");
  edit([{ do: "set", n: 7, was: "電池", kind: "案" }]);
  no([{ do: "redo" }], /やり直せる物が有りません/);
});

test("戻す: 後から画面で直された枝は残し、その数を言う", () => {
  const rev = seed();
  edit([{ do: "text", n: 3, was: "足", text: "脚" }, { do: "text", n: 7, was: "電池", text: "電源" }, { do: "add", under: 7, text: "倉庫" }]);
  const [m] = sync([{ id: "m1", rev }]).maps as Full[];
  const u = clock + 1;
  sync([{ id: "m1", rev: m.rev, nodes: { b7: { ...m.nodes.b7, t: "電気", u } } }]);
  assert.match(edit([{ do: "undo" }]), /を戻しました。1本は、後から画面で直されたので、そのまま残しました/);
  assert.deepEqual([at(3).t, at(7).t, at(9).d], ["足", "電気", 1]);
  edit([{ do: "redo" }]);
  assert.deepEqual([at(3).t, at(7).t, at(9).d], ["脚", "電気", 0], "やり直すのは、戻した枝だけ");
});

test("戻す: 足した枝に後から別の枝が付いていたら、その枝ごと残す。戻せる枝が無い時も、そう言う", () => {
  const rev = seed();
  edit([{ do: "add", under: 7, text: "倉庫", ref: "a" }, { do: "add", under: "a", text: "棚" }, { do: "text", n: 3, was: "足", text: "脚" }]);
  const [m] = sync([{ id: "m1", rev }]).maps as Full[];
  sync([{ id: "m1", rev: m.rev, nodes: { b99: b(11, "箱", idOf(10), { u: clock }) } }]);
  assert.match(edit([{ do: "undo" }]), /2本は、後から画面で直されたので/);
  assert.deepEqual([at(9).d, at(10).d, at(3).t], [0, 0, "足"]);
  edit([{ do: "set", n: 8, was: "現場", kind: "案" }]);
  sync([{ id: "m1", rev: 1e9 }]);
  const r = loadMap("m1")!.rev;
  sync([{ id: "m1", rev: r, nodes: { b8: { ...at(8), kd: "f", u: clock + 99_999 } } }]);
  assert.match(edit([{ do: "undo" }]), /^『ロボット』で、戻した枝は有りません。1本は/);
  assert.equal(at(8).kd, "f");
});

test("戻す: 戻す先の親がもう無い時と、輪になる時は、移した先に残す", () => {
  seed();
  edit([{ do: "move", n: 6, was: "車輪", under: 7 }]);
  edit([{ do: "move", n: 8, was: "現場", under: 7 }]);
  let r = loadMap("m1")!.rev;
  sync([{ id: "m1", rev: r, nodes: { b3: { ...at(3), d: 1, u: clock + 1 } } }]);
  edit([{ do: "undo" }]);
  assert.match(edit([{ do: "undo" }]), /戻した枝は有りません/);
  assert.equal(at(6).p, "b7", "前の親(3番)は、もう無い");
  // 2番の下の4番を離した後、画面で2番を4番の下へ入れた
  edit([{ do: "move", n: 4, was: "手首", under: 1 }]);
  r = loadMap("m1")!.rev;
  sync([{ id: "m1", rev: r, nodes: { b2: { ...at(2), p: "b4", u: clock + 1 } } }]);
  assert.match(edit([{ do: "undo" }]), /戻した枝は有りません/);
  assert.deepEqual([at(4).p, at(2).p], ["b1", "b4"]);
});

test("戻せるのは地図ごとに20回分。地図を省くと、声で最後に直した地図を戻す", () => {
  seed();
  for (let i = 0; i < 22; i++) edit([{ do: "text", n: 3, was: i ? `足${i - 1}` : "足", text: `足${i}` }]);
  for (let i = 0; i < 20; i++) edit([{ do: "undo" }]);
  assert.equal(at(3).t, "足1");
  no([{ do: "undo" }], /もう有りません/);
  sync([{ id: "m2", rev: 0, top: top("庭", "r"), nodes: { r: b(1, "庭", null) } }]);
  edit([{ do: "add", under: 1, text: "花" }], { map: "庭" });
  assert.match(edit([{ do: "undo" }]), /^『庭』で、「1番の下に、2番『花』を足しました」を戻しました/, "画面で開いているのはロボットでも、庭を戻す");
  assert.match(edit([{ do: "redo" }], { map: "ロボット" }), /^『ロボット』で、/);
});

test("新しい地図: 作ると、ページに届く。作った事は、声では戻せない", () => {
  seed();
  const said = edit([{ do: "new_map", text: "夏の 計画" }]);
  const id = /^『夏の 計画』で、新しい地図を作りました。まん中は1番です\n地図の id: (m\w+)$/.exec(said)![1];
  const back = sync([{ id: "m1", rev: loadMap("m1")!.rev }]).maps as Full[];
  assert.deepEqual([back.length, back[0].id, back[0].top.name, back[0].top.gone], [1, id, "夏の 計画", 0]);
  const root = back[0].nodes[back[0].top.root];
  assert.deepEqual([root.n, root.t, root.p], [1, "夏の 計画", null]);
  no([{ do: "undo" }], /新しい地図を作った事は、声では戻せません/);
  edit([{ do: "add", under: 1, text: "海" }], { map: id });
  assert.match(readMap({ map: "夏" }), /  2 海/);
  no([{ do: "new_map", text: " " }], /まん中の言葉/);
  const t = now();
  assert.equal(editMap({ ops: [{ do: "new_map", text: "冬" }], said: "" }, t), editMap({ ops: [{ do: "new_map", text: "冬" }], said: "" }, t + 9000), "2回届いても、1枚");
});

// ---------------------------------------------------------------- どの地図か・読む

test("地図を省くと、最後に値が変わった端末が開いている地図。開いたままの端末は押しのけない", () => {
  seed();
  const two = [{ id: "m1", rev: loadMap("m1")!.rev }, { id: "m2", rev: 0, top: top("庭", "r"), nodes: { r: b(1, "庭", null) } }];
  sync(two, { dev: "dPhone", cur: "m2", sel: 1 });
  assert.match(readMap({}), /^『庭』1本・画面で1番『庭』を選んでいる/);
  assert.match(readMap({ map: "m1" }), /^『ロボット』8本\n/, "開いていない地図に、選んでいる番号は出さない");
  for (let i = 0; i < 3; i++) sync([], { dev: "dA", cur: "m1", sel: 8 });
  assert.match(readMap({}), /^『庭』/, "机のパソコンは、同じ値を送り続けている");
  sync([], { dev: "dA", cur: "m1", sel: 3 });
  assert.match(readMap({}), /^『ロボット』8本・画面で3番『足』を選んでいる/);
  sync([], { dev: "dA", cur: "m1", sel: null });
  assert.match(readMap({}), /^『ロボット』8本\n/);
  assert.match(listMindMaps(), /^1\. 『ロボット』8本・いま画面で開いている\(id: m1\)\n2\. 『庭』1本\(id: m2\)$/);
  sync([], { dev: "dA", cur: null });
  assert.throws(() => readMap({}), /画面で開いている地図が分かりません。どの地図かを聞いてください: /);
});

test("名前の一部か id で選ぶ。2枚に当たれば候補を返す。しまった地図は出さない", () => {
  const one = (id: string, name: string, gone = 0) => ({ id, rev: 0, top: top(name, "r", gone), nodes: { r: b(1, name, null) } });
  assert.match(listMindMaps(), /まだ届いていません/);
  assert.throws(() => readMap({}), /まだ届いていません/);
  sync([one("mA", "庭の計画")], { cur: null });
  assert.match(readMap({}), /^『庭の計画』/, "1枚だけなら、それ");
  sync([one("mB", "庭"), one("mC", "Garden 2"), one("mD", "古い庭", 1)], { cur: null });
  assert.match(readMap({ map: "庭" }), /地図の id: mB/, "名前がちょうど同じ物を先に");
  assert.match(readMap({ map: "garden2" }), /地図の id: mC/);
  assert.match(readMap({ map: "mA" }), /^『庭の計画』/);
  sync([one("mE", "庭の道具")], { cur: null });
  assert.throws(() => readMap({ map: "庭の" }), /「庭の」に当たる地図が2枚有ります: .*『庭の計画』\(id: mA\)/);
  assert.throws(() => readMap({ map: "海" }), /「海」という地図は有りません。有るのは、/);
  assert.throws(() => readMap({ map: "mD" }), /『古い庭』は、しまってある地図です/);
  assert.ok(!listMindMaps().includes("古い庭"));
  sync(Array.from({ length: 9 }, (_, i) => one(`mZ${i}`, `地図${i}`)), { cur: null });
  assert.match(listMindMaps(), /\n10\. .*\nほかに3枚$/);
});

test("読む: 番号から下・深さ・行の数・離れた枝・写真・長い字", () => {
  const long = "あ".repeat(100);
  seed({ ...ROBO, b9: b(9, "", null, { im: { f: "x" } }), b10: b(10, long, "b6", { ln: "https://example.com", c: 1 }), b11: b(11, "絵", "b9", { im: { f: "y" } }) });
  assert.match(readMap({}), /\n（どこにもつながらない枝）\n9 （写真）\n  11 絵（写真）\n/);
  assert.match(readMap({ under: 6 }), /^[^\n]*\n6 車輪\n  10 あ{79}…（リンク example.com）（畳んである）\n地図の id/);
  assert.ok(readMap({ under: 10 }).includes(`10 ${long}（リンク example.com）`), "その枝そのものは、全文");
  assert.match(readMap({ depth: 1 }), /  2 腕［案］（下に2本）\n  3 足（下に2本）\n  7 電池/);
  assert.match(readMap({ depth: 0 }), /\n1 ロボット（下に8本）\n/);
  assert.match(readMap({ depth: 9 }), /        5 指|      5 指/);
  assert.equal(readMap({ limit: 3 }).split("\n").slice(1, -1).join("|"), "1 ロボット（下に、ほかに5本）|  2 腕［案］（下に2本）|（どこにもつながらない枝）|9 （写真）（下に1本）");
  assert.match(readMap({ limit: 1 }), /1 ロボット（下に8本）\n離れた枝が、ほかに1本\n/);
  assert.throws(() => readMap({ under: 40 }), /40番は有りません/);
});

test("親が輪になった枝と、親が消えた枝も、離れた枝として読める", () => {
  seed({ ...ROBO, b2: { ...ROBO.b2, p: "b5" }, b3: { ...ROBO.b3, d: 1 } });
  assert.match(readMap({ depth: 9 }), /（どこにもつながらない枝）\n6 車輪\n2 腕［案］\n  4 手首\n    5 指\n/);
  // 輪の中へ戻す直しは、行わない
  edit([{ do: "move", n: 2, was: "腕", under: 1 }]);
  assert.match(edit([{ do: "undo" }]), /戻した枝は有りません/);
  assert.equal(at(2).p, "b1");
});

test("書いた時刻: 端末の時計が進んでいても、前の直しより後になる。字の時刻は、字を変えた時だけ動く", () => {
  const ahead = Date.UTC(2040, 0, 1);
  seed({ ...ROBO, b7: { ...ROBO.b7, u: ahead, ut: 77 } });
  edit([{ do: "set", n: 7, was: "電池", kind: "案" }]);
  assert.deepEqual([at(7).u, at(7).ut], [ahead + 1, 77]);
  edit([{ do: "text", n: 7, was: "電池", text: "電源" }]);
  assert.deepEqual([at(7).u, at(7).ut], [ahead + 2, ahead + 2]);
});

test("読む: 字と種類で探すと、番号と、親の番号が返る", () => {
  seed({ ...ROBO, b9: b(9, "ＡＢ 車輪", "b2", { kd: "q" }) });
  assert.equal(readMap({ find: "車輪" }), "『ロボット』9本・画面で8番『現場』を選んでいる・当たった枝は2本\n9 ＡＢ 車輪［問い］(2番『腕』の下)\n6 車輪(3番『足』の下)\n地図の id: m1");
  assert.match(readMap({ find: "ab車" }), /当たった枝は1本\n9 /);
  assert.match(readMap({ kind: "問い" }), /当たった枝は2本\n9 .*\n8 現場/);
  assert.match(readMap({ kind: "q", under: 2 }), /当たった枝は1本\n9 /);
  assert.match(readMap({ find: "輪", limit: 1 }), /当たった枝は2本\n9 .*\nほかに1本\n/);
  assert.throws(() => readMap({ kind: "色" }), /種類「色」は有りません/);
});

test("種類の言葉・リンク・id の形", () => {
  assert.deepEqual(["問い", "アイデア", "事実", "決めたこと", "タスク", "気になる", "人・物", "m", "", "なし"].map(kindCode), ["q", "i", "f", "d", "t", "w", "m", "m", "", ""]);
  assert.equal(linkOf(" https://example.com/a b "), "https://example.com/a%20b");
  for (const bad of ["javascript:alert(1)", "https://a:b@example.com", "https://localhost/x", "x", `https://example.com/${"a".repeat(2000)}`]) assert.throws(() => linkOf(bad), /https/);
  assert.deepEqual(["b1", "m-a_9", "__proto__", "", "a b", 3, "a".repeat(81)].map(isId), [true, true, false, false, false, false, false]);
  assert.equal(bare("「ＡB」、 c。"), "abc");
});

// ---------------------------------------------------------------- ページとの突き合わせ

test("受け取り: 同じ u は何もしない・大きい u は入れ替え・小さい u は上書きせず返す。知らない欄も残す", () => {
  const rev = seed({ ...ROBO, b2: { ...ROBO.b2, zz: { a: 1 } } });
  assert.deepEqual(at(2).zz, { a: 1 });
  const [m] = sync([{ id: "m1", rev, nodes: { b2: { ...ROBO.b2, t: "同じ時刻" }, b3: { ...ROBO.b3, t: "新しい", u: 5000, r: 77 }, b7: { ...ROBO.b7, t: "古い", u: 3 } } }]).maps as Full[];
  assert.deepEqual([at(2).t, at(3).t, at(7).t, "r" in at(3)], ["腕", "新しい", "電池", false]);
  assert.deepEqual([m.kept, Object.keys(m.nodes), m.nodes.b7.t, m.more], [["b7"], ["b7"], "電池", false]);
});

test("字は、届いたまま持つ。声で返す時だけ、1行にする", () => {
  const rev = seed({ ...ROBO, b7: { ...ROBO.b7, t: " 電池\n  2本 " }, b8: { ...ROBO.b8, t: "あ".repeat(1500) } });
  assert.deepEqual([at(7).t, at(8).t.length], [" 電池\n  2本 ", 1500]);
  assert.match(readMap({}), /\n  7 電池 2本\n/);
  edit([{ do: "set", n: 7, was: "電池 2本", kind: "案" }]);
  assert.equal((sync([{ id: "m1", rev }]).maps[0] as Full).nodes.b7.t, " 電池\n  2本 ", "種類だけを変えた時に、字は変わらない");
});

test("送られて来なかった枝を、消したと読まない。返す物が無い地図は、並べない", () => {
  const rev = seed();
  assert.deepEqual(sync([{ id: "m1", rev, nodes: {} }]).maps, []);
  assert.equal(loadMap("m1")!.nodes.size, 8);
  const r = sync([{ id: "m1", rev, top: top("ロボット") }]);
  assert.deepEqual([r.v, r.maps, typeof r.now], [1, [], "number"], "同じ頭なら、rev も進まない");
});

test("地図の頭は、送られて来たら入れ替える。しまった地図は、声で直せない", () => {
  const rev = seed();
  const [m] = sync([{ id: "m1", rev, top: top("ロボット", "b1", 1) }]).maps as Full[];
  assert.deepEqual([m.top.gone, m.nodes, m.rev], [1, {}, rev + 1]);
  no([{ do: "add", under: 1, text: "x" }], /しまってある地図/, { map: "m1" });
  sync([{ id: "m1", rev: m.rev, top: top("ロボット") }]);
  edit([{ do: "add", under: 1, text: "箱" }]);
  sync([{ id: "m1", rev: loadMap("m1")!.rev, top: top("ロボット", "b1", 1) }]);
  no([{ do: "undo" }], /しまってある地図/);
  assert.throws(() => sync([{ id: "m9", rev: 0, top: { name: "x" } }]), /top の形/);
});

test("写しが無い地図・写しの方が古い地図は、reset を返して、ほかの地図は続ける", () => {
  const rev = seed();
  edit([{ do: "text", n: 3, was: "足", text: "脚" }]);
  const r = sync([{ id: "m8", rev: 0 }, { id: "m9", rev: 4, top: top("x", "r") }, { id: "m1", rev }]).maps;
  assert.deepEqual(r.slice(0, 2), [{ id: "m8", reset: true }, { id: "m9", reset: true }]);
  assert.equal((r[2] as Full).nodes.b3.t, "脚");
  assert.deepEqual(sync([{ id: "m1", rev: 1e6 }]).maps, [{ id: "m1", reset: true }], "控えから戻して、写しが古くなった時");
});

test("大きい地図は200本ずつ分ける。変わった順に、もれなく・重ならずに届く", () => {
  const big: Nodes = { b1: b(1, "大きな地図", null) };
  for (let i = 2; i <= 650; i++) big[`b${i}`] = b(i, `枝${i}`, "b1");
  const page = new Page("dBig");
  page.maps.m1 = { top: top("大きな地図"), nodes: big };
  page.run();
  assert.equal(loadMap("m1")!.nodes.size, 650);
  const other = new Page("dNew");
  const sizes: number[] = [];
  other.seen = (r) => sizes.push(...r.maps.map((m) => Object.keys((m as Full).nodes).length));
  other.run();
  assert.deepEqual(sizes, [200, 200, 200, 50]);
  assert.deepEqual(Object.keys(other.maps.m1.nodes).sort(), Object.keys(big).sort());
});

test("300KB を超える時も分ける。1本が大きくても止まらない", () => {
  const big: Nodes = { b1: b(1, "写真の地図", null, { im: { f: "x".repeat(310_000) } }) };
  for (let i = 2; i <= 6; i++) big[`b${i}`] = b(i, "枝", "b1", { zz: "あ".repeat(33_000) });
  seed({ b1: big.b1 });
  const rest = Object.entries(big).slice(1);
  for (const [id, v] of rest) sync([{ id: "m1", rev: loadMap("m1")!.rev, nodes: { [id]: v } }]);
  const other = new Page("dNew");
  const sizes: number[] = [];
  other.seen = (r) => sizes.push(...r.maps.map((m) => Object.keys((m as Full).nodes).length));
  other.run();
  assert.deepEqual(sizes, [1, 3, 2]);
  assert.throws(() => sync([{ id: "m1", rev: 1, nodes: { b9: b(9, "x", "b1", { zz: "あ".repeat(140_000) }) } }]), /400KBまで/);
});

test("上限: 枝は2000本・地図は100枚。入り切らない枝だけを kept に入れて full を付け、ほかは続ける", () => {
  seed();
  const db = getDb();
  for (let i = 100; i < 2091; i++) db.run(sql`INSERT INTO mind_nodes (map_id, id, u, r, body) VALUES ('m1', ${`b${i}`}, 1, 1, ${JSON.stringify(b(i, "枝", "b1"))})`);
  const rev = loadMap("m1")!.rev;
  const [m] = sync([{ id: "m1", rev, nodes: { bA: b(3000, "入る", "b1"), bB: b(3001, "入らない", "b1"), b3: { ...ROBO.b3, t: "直し", u: 9000 } } }, { id: "m2", rev: 0, top: top("庭", "r"), nodes: { r: b(1, "庭", null) } }]).maps as Full[];
  assert.deepEqual([m.kept, m.full, at(3000).t, at(3).t, loadMap("m1")!.nodes.size], [["bB"], true, "入る", "直し", 2000]);
  assert.ok(loadMap("m2"), "ほかの地図は続ける");
  no([{ do: "add", under: 1, text: "x" }], /2000本まで/, { map: "m1" });
  for (let i = 0; i < 98; i++) db.run(sql`INSERT INTO mind_maps (id, rev, top, at) VALUES (${`mx${i}`}, 1, ${JSON.stringify(top(`x${i}`, "r"))}, 1)`);
  const over = { id: "mNew", rev: 0, top: top("101枚目", "r"), nodes: { r: b(1, "x", null) } };
  const mine = (r: ReturnType<typeof sync>) => r.maps.filter((x) => x.id === "mNew");
  const [f] = mine(sync([over])) as Full[];
  assert.deepEqual([f.full, f.kept, f.nodes, f.more, loadMap("mNew")], [true, ["r"], {}, false, null]);
  assert.deepEqual(mine(sync([{ id: "mNew", rev: 0 }])), [], "送って来ない回は、並べない(reset も返さない)");
  no([{ do: "new_map", text: "x" }], /100枚まで/);
});

test("形の違う物は断る。読めない枝は、受け取らずに kept に入れる", () => {
  seed();
  assert.throws(() => sync([], { v: 2 }), /v は 1 だけ/);
  assert.throws(() => sync([{ id: "__proto__", rev: 0 }]), /id の形/);
  assert.throws(() => sync([{ id: "m1", rev: 1 }, { id: "m1", rev: 1 }]), /同じ地図が2つ/);
  for (const rev of [-1, 1.5, "3"]) assert.throws(() => sync([{ id: "m1", rev }]), /rev は0以上/);
  const rev = loadMap("m1")!.rev;
  const nodes = JSON.parse('{"__proto__":{"u":1,"t":"x"},"bad id":{"u":1},"bC":{"t":"u が無い"},"bD":7}') as Nodes;
  assert.deepEqual((sync([{ id: "m1", rev, nodes }]).maps[0] as Full).kept, ["__proto__", "bad id", "bC", "bD"]);
  assert.equal(loadMap("m1")!.nodes.size, 8);
});

// ---------------------------------------------------------------- ページのまね

type Shelf = { rev: number; base: Nodes; top: string };
const PARTS = [["t", "ut"], ["kd"], ["im"], ["ln", "lt"], ["p", "o", "x", "y"], ["c"], ["d"], ["n"], ["by"]];
const eq = (x: unknown, y: unknown) => JSON.stringify(x || 0) === JSON.stringify(y || 0);

/** 受け渡しの決まりどおりに動く、地図のページのまね */
class Page {
  maps: Record<string, { top: Record<string, unknown>; nodes: Nodes }> = {};
  shelf: Record<string, Shelf> = {};
  parts: Record<string, Nodes> = {};
  seen: (r: ReturnType<typeof syncMaps>) => void = () => {};
  constructor(readonly dev: string) {}

  put(map: string, id: string, over: Partial<Branch>) {
    const was = this.maps[map].nodes[id];
    const u = Math.max(clock, (was?.u ?? 0) + 1);
    this.maps[map].nodes[id] = { ...(was ?? b(0, "", null)), ...over, u, ut: was && (over.t ?? was.t) === was.t ? was.ut : u };
  }
  /** 両方で変えた枝を、欄ごとに合わせる */
  private join(mine: Branch, theirs: Branch, base: Branch): Branch {
    const out = { ...theirs };
    let kept = false;
    for (const g of PARTS) {
      const key = g[0] === "t" ? ["t"] : g;
      const differs = (x: Branch, y: Branch) => key.some((f) => !eq(x[f], y[f]));
      if (differs(mine, base) && (!differs(theirs, base) || mine.u >= theirs.u) && differs(mine, theirs)) {
        for (const f of g) out[f] = mine[f] ?? null;
        kept = true;
      }
    }
    return kept ? { ...out, u: Math.max(mine.u, theirs.u) + 1 } : theirs;
  }
  private once(): boolean {
    const sent: Record<string, Nodes> = {};
    const maps: Record<string, unknown>[] = [];
    let room = 200;
    let again = false;
    for (const [id, m] of Object.entries(this.maps)) {
      const k = this.shelf[id];
      const nodes: Nodes = {};
      for (const [i, v] of Object.entries(m.nodes)) {
        if (k?.base[i]?.u === v.u) continue;
        if (room-- < 1) {
          again = true;
          break;
        }
        nodes[i] = copy(v);
      }
      sent[id] = nodes;
      maps.push({ id, rev: k?.rev ?? 0, ...(k?.top === JSON.stringify(m.top) ? {} : { top: m.top }), ...(Object.keys(nodes).length ? { nodes } : {}) });
    }
    for (const id of Object.keys(this.parts)) if (!this.maps[id]) maps.push({ id, rev: this.shelf[id].rev });
    const r = syncMaps(copy({ v: 1, dev: this.dev, cur: null, sel: null, maps }), now());
    this.seen(r);
    for (const g of r.maps) {
      if ("reset" in g) {
        delete this.shelf[g.id];
        delete this.parts[g.id];
        delete sent[g.id];
        again = true;
        continue;
      }
      const k = (this.shelf[g.id] ??= { rev: 0, base: {}, top: "" });
      k.rev = g.rev;
      if (g.more) again = true;
      const mine = this.maps[g.id];
      if (!mine) {
        const part = Object.assign((this.parts[g.id] ??= {}), g.nodes);
        if (g.more) continue;
        delete this.parts[g.id];
        this.maps[g.id] = { top: g.top, nodes: copy(part) };
        Object.assign(k, { base: copy(part), top: JSON.stringify(g.top) });
        continue;
      }
      for (const [i, v] of Object.entries(g.nodes)) {
        const l = mine.nodes[i];
        const base = k.base[i];
        if (!l || (base && l.u === base.u)) mine.nodes[i] = copy(v);
        else if (l.u !== v.u) mine.nodes[i] = base ? this.join(l, v, base) : l.u > v.u ? l : copy(v);
        k.base[i] = copy(v);
      }
    }
    for (const [id, nodes] of Object.entries(sent)) {
      const k = (this.shelf[id] ??= { rev: 0, base: {}, top: "" });
      const g = r.maps.find((x) => x.id === id) as Full | undefined;
      for (const [i, v] of Object.entries(nodes)) if (!(g && (i in g.nodes || g.kept.includes(i)))) k.base[i] = v;
      k.top = JSON.stringify((maps.find((x) => x.id === id) as { top?: unknown }).top ?? JSON.parse(k.top));
    }
    return again;
  }
  /** 合わせ終わるまで回す。回数を返す */
  run(): number {
    for (let i = 1; i < 30; i++) if (!this.once()) return i;
    return assert.fail("合わせ終わらない");
  }
}

const body = (x: Branch) => ({ n: x.n, t: x.t, p: x.p, o: x.o, kd: x.kd || "", ln: x.ln || "", c: x.c || 0, d: x.d || 0, u: x.u });

test("声とページがばらばらに直し続けても、合わせると両方が同じになる", () => {
  let seedNo = 7;
  const rnd = (k: number) => (seedNo = (seedNo * 48271) % 2147483647) % k;
  const page = new Page("dA");
  page.maps.m1 = { top: top("ロボット"), nodes: copy(ROBO) };
  page.run();
  let words = 0;
  let clashes = 0;
  page.seen = (r) => (clashes += r.maps.reduce((a, g) => a + ("kept" in g ? g.kept.length : 0), 0));
  for (let round = 0; round < 250; round++) {
    const mine = () => Object.entries(page.maps.m1.nodes).filter(([i, x]) => !x.d && i !== "b1");
    const kind = ["q", "i", "f", ""][rnd(4)];
    let hot = "";
    // ページの側
    for (let k = rnd(3); k > 0; k--) {
      const list = mine();
      const [id, x] = list[rnd(list.length)];
      const how = rnd(5);
      hot = id;
      if (how === 0) page.put("m1", `bP${round}-${k}`, { n: Math.max(...Object.values(page.maps.m1.nodes).map((v) => v.n)) + 1, t: `画面${++words}`, p: id, o: rnd(9) });
      else if (how === 1) page.put("m1", id, { t: `画面${++words}` });
      else if (how === 2) page.put("m1", id, { kd: kind });
      else if (how === 3) page.put("m1", id, { c: x.c ? 0 : 1 });
      else if (list.length > 12) page.put("m1", id, { d: 1 });
    }
    // 声の側
    for (let k = rnd(3); k > 0; k--) {
      const m = loadMap("m1")!;
      const list = [...m.nodes].filter(([i, x]) => !x.d && i !== "b1" && [...m.nodes.values()].filter((y) => !y.d && y.n === x.n).length === 1).map(([, x]) => x);
      if (!list.length) continue;
      // 半分は、ページが今さわった枝を、声でも直す
      const x = (rnd(2) && list.find((v) => m.nodes.get(hot) === v)) || list[rnd(list.length)];
      const y = list[rnd(list.length)];
      const pick: Op[] = [
        { do: "add", under: x.n, text: `声${++words}`, kind },
        { do: "text", n: x.n, was: x.t, text: `声${++words}` },
        { do: "set", n: x.n, was: x.t, kind },
        { do: "move", n: x.n, was: x.t, under: y.n },
        { do: "undo" },
        { do: "redo" },
      ];
      try {
        edit([pick[rnd(pick.length)]]);
      } catch (e) {
        assert.match(String(e), /自分の下や隣|戻せる物が|やり直せる物が|まだ有りません/);
      }
    }
    const turns = page.run();
    assert.ok(turns <= 4, `${round}回目: ${turns}回かかった`);
    // ページは、同じ番号が2本になったら、後から出来た方を振り直して送る
    const used = new Set<number>();
    for (const [id, x] of Object.entries(page.maps.m1.nodes)) {
      if (used.has(x.n)) page.put("m1", id, { n: Math.max(...Object.values(page.maps.m1.nodes).map((v) => v.n)) + 1 });
      used.add(page.maps.m1.nodes[id].n);
    }
    page.run();
    const here = Object.fromEntries([...loadMap("m1")!.nodes].map(([i, x]) => [i, body(x)]).sort());
    const there = Object.fromEntries(Object.entries(page.maps.m1.nodes).map(([i, x]) => [i, body(x)] as [string, unknown]).sort());
    assert.deepEqual(here, there, `${round}回目`);
  }
  const m = loadMap("m1")!;
  assert.ok(m.nodes.size > 60);
  assert.ok(clashes > 10, `両方が同じ枝を変えた回が、${clashes}本`);
  const t = treeOf(m);
  assert.equal([...t.kids.keys()].length, [...m.nodes.values()].filter((x) => !x.d).length, "木にすると、消していない枝が全部出る");
});

// ---------------------------------------------------------------- 道具として

const call = async (ai: string, method: string, params: Record<string, unknown> = {}) => {
  process.env.API_TOKEN = "sk-1923";
  try {
    const res = await mcpRoute(
      new NextRequest("http://localhost/api/mcp", {
        method: "POST",
        headers: { authorization: "Bearer sk-1923", "x-actor-id": ai, "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      })
    );
    const raw = await res.text();
    const line = raw.split("\n").find((l) => l.startsWith("data:"));
    return (JSON.parse(line ? line.slice(5) : raw) as { result: Record<string, unknown> }).result;
  } finally {
    delete process.env.API_TOKEN;
  }
};
type Answer = { content: { text: string }[]; isError?: boolean };
const use = async (ai: string, name: string, args: Record<string, unknown> = {}) => (await call(ai, "tools/call", { name, arguments: args })) as unknown as Answer;

test("道具: 声の会話の AI とページは使える。作業のセッションには、読ませない・書かせない", async () => {
  const { tools } = (await call("ClaudeTalk", "tools/list")) as { tools: { name: string; annotations: { readOnlyHint: boolean } }[] };
  assert.deepEqual(tools.filter((t) => t.name.startsWith("mind_")).map((t) => [t.name, t.annotations.readOnlyHint]), [["mind_list", true], ["mind_read", true], ["mind_edit", false], ["mind_sync", false]]);
  const sent = await use("ClaudeTalk", "mind_sync", { v: 1, dev: "dA", cur: "m1", sel: null, maps: [{ id: "m1", rev: 0, top: top("ロボット"), nodes: ROBO }] });
  assert.equal(sent.content.length, 1, "ページが読むのは1つ目の文だけ。ほかの文を足さない");
  const r = JSON.parse(sent.content[0].text) as ReturnType<typeof syncMaps>;
  assert.deepEqual([r.v, (r.maps[0] as Full).nodes], [1, {}]);
  assert.match((await use("ClaudeTalk", "mind_edit", { ops: [{ do: "move", n: 7, was: "電池", under: null }, { do: "add", under: "2", text: "肩", after: null }], said: "離して" })).content[0].text, /どこにもつながない枝にしました。2番の下に、9番『肩』を足しました/);
  assert.match((await use("ClaudeTalk", "mind_list")).content[0].text, /^1\. 『ロボット』9本/);
  const bad = await use("ClaudeTalk", "mind_read", { under: 99 });
  assert.deepEqual([bad.isError, bad.content[0].text], [true, "Error: 99番は有りません"]);
  for (const ai of ["claude-code:app-dev", "someone", ""]) {
    for (const [name, args] of [["mind_list", {}], ["mind_read", {}], ["mind_edit", { ops: [{ do: "undo" }], said: "" }], ["mind_sync", { v: 1, maps: [] }]] as const) {
      const a = await use(ai, name, args);
      assert.equal(a.isError, true, `${ai} ${name}`);
      assert.match(a.content[0].text, /作業のセッションからは、読み書きできません/);
    }
  }
});
