/**
 * #637: 依存図の画面で、タスクを探しやすくし、どれから手を付けるかを見せる。
 * - あなたの番のタスクを、やる順(今日まで・優先 → ほかを待たせている → 7日以内 → その他)に並べる
 * - 順の根拠(締切・予定・待たせている件数・優先度)を札で出す
 * - 題名・番号などの語で探す
 * #638: 矢印の無い、同じ計画のタスクを1つの枠にまとめる。
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { createTask, updateTask } from "../lib/tasks";
import { dependencyGraph, setPrerequisites } from "../lib/deps";
import { GET as depsGet } from "../app/api/deps/route";
import { doDate, rankTurns, SOON_DAYS, TIER_LABELS, TIER_ORDER, turnReasons, turnTier, type Rankable } from "../lib/turnRank";
import { matchesTokens, searchTokens } from "../lib/graphSearch";
import { withoutPlanLabel } from "../lib/planLabel";
import { matchRegions } from "../lib/graphRegions";

const AI = "ai:claude-code:haruki";
const TODAY = "2026-11-11";
const clear = () => {
  const db = getDb();
  db.run(sql`DELETE FROM task_deps`);
  db.run(sql`DELETE FROM questions`);
  db.run(sql`DELETE FROM tasks`);
};
const mk = (title: string, extra: Record<string, unknown> = {}) => createTask({ title, status: "todo", project: "u637", ...extra }, "human");
const r = (seq: number, extra: Partial<Rankable> = {}): Rankable => ({ seq, dueDate: null, scheduledDate: null, priority: null, waiting: 0, ...extra });

test("やる日: 予定日と締切の早い方。時刻が付いていても日付で比べる", () => {
  assert.equal(doDate(r(1)), null);
  assert.equal(doDate(r(1, { dueDate: "2026-11-20" })), "2026-11-20");
  assert.equal(doDate(r(1, { scheduledDate: "2026-11-15" })), "2026-11-15");
  assert.equal(doDate(r(1, { dueDate: "2026-11-20", scheduledDate: "2026-11-15" })), "2026-11-15");
  assert.equal(doDate(r(1, { dueDate: "2026-11-12", scheduledDate: "2026-11-15" })), "2026-11-12");
  assert.equal(doDate(r(1, { dueDate: "2026-11-12T09:00:00" })), "2026-11-12");
});

test("段: 今日まで・優先 → ほかを待たせている → 7日以内 → その他", () => {
  assert.deepEqual(TIER_ORDER, ["now", "blocking", "soon", "later"]);
  assert.equal(SOON_DAYS, 7);
  // 今日まで・優先
  assert.equal(turnTier(r(1, { dueDate: TODAY }), TODAY), "now", "締切が今日");
  assert.equal(turnTier(r(1, { dueDate: "2026-11-10" }), TODAY), "now", "締切を過ぎた");
  assert.equal(turnTier(r(1, { scheduledDate: TODAY, dueDate: "2026-12-01" }), TODAY), "now", "予定日が今日");
  assert.equal(turnTier(r(1, { priority: 0 }), TODAY), "now", "P0 は日付が無くても先");
  assert.equal(turnTier(r(1, { priority: 1 }), TODAY), "now", "P1 も先");
  assert.equal(turnTier(r(1, { priority: 2 }), TODAY), "later", "P2 は段を上げない");
  // ほかを待たせている(日付が近い物より先)
  assert.equal(turnTier(r(1, { waiting: 1 }), TODAY), "blocking");
  assert.equal(turnTier(r(1, { waiting: 3, dueDate: "2026-11-13" }), TODAY), "blocking");
  assert.equal(turnTier(r(1, { waiting: 3, dueDate: TODAY }), TODAY), "now", "今日までの物は、待たせていても「今日まで」");
  // 7日以内: 明日から7日後まで
  assert.equal(turnTier(r(1, { dueDate: "2026-11-12" }), TODAY), "soon");
  assert.equal(turnTier(r(1, { dueDate: "2026-11-18" }), TODAY), "soon", "ちょうど7日後");
  assert.equal(turnTier(r(1, { dueDate: "2026-11-19" }), TODAY), "later", "8日後");
  assert.equal(turnTier(r(1, { dueDate: "2026-12-03" }), "2026-11-28"), "soon", "月をまたぐ");
  assert.equal(turnTier(r(1), TODAY), "later", "日付も待ちも無い");
  assert.deepEqual(Object.keys(TIER_LABELS).sort(), [...TIER_ORDER].sort());
});

test("やる順: 段の順に並べ、段の中は根拠の強い順。同じなら番号の小さい順", () => {
  const nodes = [
    r(1), // その他
    r(2, { dueDate: "2026-11-30" }), // その他(日付あり)
    r(3, { dueDate: "2026-11-14" }), // 7日以内
    r(4, { dueDate: "2026-11-12" }), // 7日以内(より近い)
    r(5, { waiting: 2 }), // 待たせている
    r(6, { waiting: 9 }), // 待たせている(多い)
    r(7, { dueDate: TODAY }), // 今日まで
    r(8, { dueDate: "2026-11-01" }), // 今日まで(古い)
    r(9, { priority: 0 }), // 今日まで・優先(P0)
    r(10, { priority: 1 }), // 今日まで・優先(P1)
    r(11, { waiting: 2 }), // 待たせている(5 と同じ件数)
    r(12, { priority: 2 }), // その他(優先度あり)
    r(13), // その他
  ];
  const out = rankTurns(nodes, TODAY);
  assert.deepEqual(
    out.map((x) => x.node.seq),
    [9, 10, 8, 7, 6, 5, 11, 4, 3, 12, 2, 1, 13]
  );
  assert.deepEqual(
    out.map((x) => x.tier),
    ["now", "now", "now", "now", "blocking", "blocking", "blocking", "soon", "soon", "later", "later", "later", "later"]
  );
  // 渡した並びは変えない
  assert.deepEqual(nodes.map((n) => n.seq), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
  // 今日までの中で、待たせている件数が多い方を先にする(優先度と日付が同じ時)
  const tie = rankTurns([r(1, { dueDate: TODAY }), r(2, { dueDate: TODAY, waiting: 4 })], TODAY);
  assert.deepEqual(tie.map((x) => x.node.seq), [2, 1]);
  // 番号の無い物は後ろ
  assert.deepEqual(rankTurns([r(1), { ...r(0), seq: null }, r(2)], TODAY).map((x) => x.node.seq), [1, 2, null]);
  assert.deepEqual(rankTurns([], TODAY), []);
});

test("順の根拠: 優先度 → 締切 → 予定 → 待たせている件数。過ぎた日と今日に印を付ける", () => {
  assert.deepEqual(turnReasons(r(1), TODAY), []);
  assert.deepEqual(turnReasons(r(1, { dueDate: "2026-11-01" }), TODAY), [{ text: "締切 11/1 超過", tone: "late" }]);
  assert.deepEqual(turnReasons(r(1, { dueDate: TODAY }), TODAY), [{ text: "締切 11/11 今日", tone: "today" }]);
  assert.deepEqual(turnReasons(r(1, { dueDate: "2026-12-05" }), TODAY), [{ text: "締切 12/5", tone: "plain" }]);
  assert.deepEqual(turnReasons(r(1, { scheduledDate: TODAY }), TODAY), [{ text: "予定 11/11 今日", tone: "today" }]);
  assert.deepEqual(turnReasons(r(1, { scheduledDate: "2026-11-09" }), TODAY), [{ text: "予定 11/9", tone: "late" }]);
  assert.deepEqual(turnReasons(r(1, { dueDate: "2026-11-20", scheduledDate: "2026-11-20" }), TODAY), [{ text: "締切 11/20", tone: "plain" }], "同じ日は重ねない");
  assert.deepEqual(
    turnReasons(r(1, { priority: 1, dueDate: "2026-11-20T10:00:00", scheduledDate: "2026-11-13", waiting: 3 }), TODAY),
    [
      { text: "P1", tone: "pri" },
      { text: "締切 11/20", tone: "plain" },
      { text: "予定 11/13", tone: "plain" },
      { text: "3件が待つ", tone: "block" },
    ]
  );
  assert.deepEqual(turnReasons(r(1, { priority: 0 }), TODAY), [{ text: "P0", tone: "pri" }]);
  assert.deepEqual(turnReasons(r(1, { priority: 2 }), TODAY), [{ text: "P2", tone: "plain" }]);
});

test("探す: 空白で区切った語をすべて含む物が当たる。全角と半角・大文字と小文字は区別しない", () => {
  assert.deepEqual(searchTokens(""), []);
  assert.deepEqual(searchTokens("   "), []);
  assert.deepEqual(searchTokens("店 物件"), ["店", "物件"]);
  assert.deepEqual(searchTokens("店　物件"), ["店", "物件"], "全角の空白");
  assert.deepEqual(searchTokens("ＮＩＳＡ　＃１２"), ["nisa", "#12"], "全角の英数字");
  const text = "【家族NISA】T5 口座を開く #612 company 自分";
  assert.equal(matchesTokens(text, searchTokens("nisa")), true);
  assert.equal(matchesTokens(text, searchTokens("口座 #612")), true);
  assert.equal(matchesTokens(text, searchTokens("口座 #613")), false, "1語でも外れたら当たらない");
  assert.equal(matchesTokens(text, searchTokens("ｃｏｍｐａｎｙ")), true);
  assert.equal(matchesTokens(text, []), false, "語が無い時は当たりにしない");
});

test("依存図のカードに、予定日と優先度を添える", () => {
  clear();
  const a = mk("前提", { priority: 1, scheduledDate: "2026-11-12", dueDate: "2026-11-20" });
  const b = mk("後続");
  setPrerequisites(b.id, [a.id], AI);
  const by = new Map(dependencyGraph({ project: "u637" }).nodes.map((n) => [n.id, n]));
  assert.deepEqual([by.get(a.id)!.priority, by.get(a.id)!.scheduledDate, by.get(a.id)!.dueDate], [1, "2026-11-12", "2026-11-20"]);
  assert.deepEqual([by.get(b.id)!.priority, by.get(b.id)!.scheduledDate], [null, null]);
  assert.equal(by.get(a.id)!.waiting, 1);
});

test("計画の枠: 矢印の無い、同じ【名前】のタスクを1つにまとめる", () => {
  clear();
  const k1 = mk("【くすのき】1 音階");
  const k2 = mk("【くすのき】2 曲の前半", { status: "backlog" });
  const k3 = mk("【くすのき】3 曲の後半", { status: "inbox" });
  const kDone = mk("【くすのき】0 楽譜を買う");
  updateTask(kDone.id, { status: "done" }, "human");
  const kArchived = mk("【くすのき】やめた段");
  updateTask(kArchived.id, { status: "archived" }, "human");
  const kDaily = mk("【くすのき】毎日の指ならし", { recur: "day" });
  const kAi = mk("【くすのき】4 録音を聞いて直す所を挙げる", { assigneeType: "ai", assigneeId: "claude-code:haruki" });
  // 矢印のある段は、図の側に出る(枠には入れない)。同じ【名前】の連なりがある時は、下の領域のテストで確かめる
  const linkedA = mk("【発表】1 場所を決める");
  const linkedB = mk("【発表】2 発表する");
  setPrerequisites(linkedB.id, [linkedA.id], AI);
  // 1件だけの【名前】は枠にしない
  const lone = mk("【相談】来月の予定");
  const plain = mk("名前の無い単発");

  const g = dependencyGraph({ project: "u637", groups: true, singles: true });
  assert.equal(g.groups!.length, 1);
  const kusu = g.groups![0];
  assert.deepEqual(
    { key: kusu.key, kind: kusu.kind, title: kusu.title, parentId: kusu.parentId, parentSeq: kusu.parentSeq, total: kusu.total, done: kusu.done },
    { key: "label:くすのき", kind: "label", title: "くすのき", parentId: null, parentSeq: null, total: 5, done: 1 }
  );
  assert.deepEqual(kusu.nodes.map((n) => n.id), [k1.id, k2.id, k3.id, kAi.id], "作った順。済んだ段・Archive・繰り返し・矢印のある段は入れない");
  assert.deepEqual(kusu.nodes.map((n) => n.mine), [true, true, true, false], "Inbox・Backlog の段も、人間の担当なら番");
  assert.deepEqual(kusu.nodes.map((n) => [n.blocked, n.waiting]), [[false, 0], [false, 0], [false, 0], [false, 0]]);
  // 枠に入れた段は、単発の並びに重ねて出さない。枠に入らない物は、今までどおり単発に出る
  const singleIds = g.singles!.map((n) => n.id);
  assert.equal(singleIds.includes(k1.id), false);
  assert.equal(singleIds.includes(kAi.id), false);
  assert.deepEqual(new Set(singleIds), new Set([lone.id, plain.id, kDaily.id]));
  assert.deepEqual(new Set(g.nodes.map((n) => n.id)), new Set([linkedA.id, linkedB.id]));

  // 「片付いた連なりも出す」の時は、済んだ段も枠に出す
  const all = dependencyGraph({ project: "u637", groups: true, includeDone: true }).groups![0];
  assert.deepEqual(all.nodes.map((n) => n.id), [k1.id, k2.id, k3.id, kDone.id, kAi.id]);
  assert.deepEqual([all.total, all.done], [5, 1]);

  // 頼まなければ付けない。その時、単発の並びは今までどおり(枠の段も入る)
  const without = dependencyGraph({ project: "u637", singles: true });
  assert.equal("groups" in without, false);
  assert.equal(without.singles!.some((n) => n.id === k1.id), true);

  // 頼んだ時は、連なりの領域も付く(ここでは、取り込む段が無い)
  assert.deepEqual(g.chains!.map((c) => [c.title, c.labeled, c.nodeIds, c.rest, c.total, c.done]), [["発表", true, [linkedA.id, linkedB.id], [], 2, 0]]);
  assert.equal("chains" in without, false);

  // すべて済んだ計画は、枠にしない
  for (const t of [k1, k2, k3, kAi]) updateTask(t.id, { status: "done" }, "human");
  assert.deepEqual(dependencyGraph({ project: "u637", groups: true }).groups, []);
  assert.deepEqual(dependencyGraph({ project: "u637", groups: true, includeDone: true }).groups, [], "済んだ計画は、片付いた物を出す時も枠にしない");
});

test("計画の枠: 同じ親タスクの子をまとめる。親が終わっていれば、題名の【名前】で見る", () => {
  clear();
  const parent = mk("引っ越しの準備");
  const c1 = mk("段ボールを頼む", { parentId: parent.id });
  const c2 = mk("【役所】転出届を出す", { parentId: parent.id });
  const c3 = mk("電気を止める", { parentId: parent.id, status: "backlog" });
  // 子が1件だけの親は、枠にしない
  const small = mk("小さな親");
  const only = mk("1件だけの子", { parentId: small.id });
  // 終わった親の子は、題名の【名前】でまとめる
  const oldParent = mk("終わった親");
  const o1 = mk("【片付け】本を売る", { parentId: oldParent.id });
  const o2 = mk("【片付け】服を出す", { parentId: oldParent.id });
  updateTask(oldParent.id, { status: "done" }, "human");

  const g = dependencyGraph({ project: "u637", groups: true, singles: true });
  const byKey = new Map(g.groups!.map((x) => [x.key, x]));
  assert.deepEqual([...byKey.keys()].sort(), [`label:片付け`, `parent:${parent.id}`].sort());
  const move = byKey.get(`parent:${parent.id}`)!;
  assert.deepEqual([move.kind, move.title, move.parentId, move.parentSeq, move.total, move.done], ["parent", "引っ越しの準備", parent.id, parent.seq, 3, 0]);
  assert.deepEqual(move.nodes.map((n) => n.id), [c1.id, c2.id, c3.id], "親子が先。子の題名に【名前】があっても、親の枠に入れる");
  assert.deepEqual(byKey.get("label:片付け")!.nodes.map((n) => n.id), [o1.id, o2.id]);
  // 親そのものと、枠にならなかった子は、単発に出る
  const singleIds = new Set(g.singles!.map((n) => n.id));
  assert.deepEqual(singleIds, new Set([parent.id, small.id, only.id]));
});

test("計画の枠の並び: あなたの番の段がある枠を先に、その中は新しい計画を先に。プロジェクトで絞れる", () => {
  clear();
  const ai = { assigneeType: "ai", assigneeId: "claude-code:haruki" };
  mk("【古いAIの計画】1", ai);
  mk("【古いAIの計画】2", ai);
  mk("【古い自分の計画】1");
  mk("【古い自分の計画】2");
  mk("【新しいAIの計画】1", ai);
  mk("【新しいAIの計画】2", ai);
  mk("【新しい自分の計画】1", ai);
  mk("【新しい自分の計画】2");
  mk("【よそ】1", { project: "other637" });
  mk("【よそ】2", { project: "other637" });
  assert.deepEqual(
    dependencyGraph({ project: "u637", groups: true }).groups!.map((x) => x.title),
    ["新しい自分の計画", "古い自分の計画", "新しいAIの計画", "古いAIの計画"]
  );
  assert.deepEqual(dependencyGraph({ project: "other637", groups: true }).groups!.map((x) => x.title), ["よそ"]);
  assert.equal(dependencyGraph({ groups: true }).groups!.length, 5);
  // 矢印が1本も無くても、枠は返す
  assert.deepEqual(dependencyGraph({ groups: true }).nodes, []);
});

test("受け口: ?groups=1 の時だけ、計画の枠を添える", async () => {
  clear();
  const a = mk("【枠】1");
  const b = mk("【枠】2");
  process.env.API_TOKEN = "ux-637-route";
  process.env.APP_PASSWORD = "pw-637";
  try {
    const get = async (url: string) => {
      const res = await depsGet(new NextRequest(`http://localhost${url}`, { headers: { authorization: "Bearer ux-637-route" } }));
      return { status: res.status, body: (await res.json()) as { groups?: { title: string; nodes: { id: string }[] }[]; singles?: { id: string }[] } };
    };
    const plain = await get("/api/deps?singles=1");
    assert.equal(plain.body.groups, undefined);
    assert.deepEqual(new Set(plain.body.singles!.map((n) => n.id)), new Set([a.id, b.id]));
    const withGroups = await get("/api/deps?groups=1&singles=1");
    assert.deepEqual(withGroups.body.groups!.map((x) => [x.title, x.nodes.map((n) => n.id)]), [["枠", [a.id, b.id]]]);
    assert.deepEqual(withGroups.body.singles, []);
    assert.equal((await get("/api/deps?groups=0")).body.groups, undefined);
    assert.equal((await get("/api/deps?groups=1&project=nothing637")).body.groups!.length, 0);
  } finally {
    delete process.env.API_TOKEN;
    delete process.env.APP_PASSWORD;
  }
});

test("連なりの領域: 名前は、段の【名前】のうち、いちばん多い物。無ければ、最後に来る段の題名", () => {
  clear();
  // 【店】が2段、【宣伝】が1段の連なり
  const a = mk("【店】1 売る物を決める");
  const b = mk("【宣伝】チラシを作る");
  const c = mk("【店】2 店を開く");
  setPrerequisites(b.id, [a.id], AI);
  setPrerequisites(c.id, [b.id], AI);
  // 【名前】の無い連なり。最後に来る段(ほかの段の前提になっていない段)の題名にする
  const d = mk("棚を選ぶ");
  const e = mk("棚を組む");
  const f = mk("金具を買う");
  setPrerequisites(e.id, [d.id, f.id], AI);
  // 【名前】が同じ数の連なり。番号の小さい段の【名前】にする
  const x = mk("【旅】宿を取る");
  const y = mk("【出張】切符を買う");
  setPrerequisites(y.id, [x.id], AI);
  updateTask(a.id, { status: "done" }, "human");

  const g = dependencyGraph({ project: "u637", groups: true });
  const by = new Map(g.chains!.map((r) => [r.title, r]));
  assert.deepEqual([...by.keys()].sort(), ["店", "旅", "棚を組む"].sort());
  const shop = by.get("店")!;
  assert.deepEqual([shop.key, shop.labeled, shop.nodeIds, shop.total, shop.done, shop.rest], [`chain:${a.seq}`, true, [a.id, b.id, c.id], 3, 1, []], "番号の小さい順。済んだ段も数える");
  const shelf = by.get("棚を組む")!;
  assert.deepEqual([shelf.key, shelf.labeled, shelf.nodeIds, shelf.total, shelf.done], [`chain:${d.seq}`, false, [d.id, e.id, f.id], 3, 0]);
  assert.equal(by.get("旅")!.labeled, true);
  // 頼まなければ付けない
  assert.equal("chains" in dependencyGraph({ project: "u637" }), false);
  // 終わりの段(ほかの段の前提になっていない段)が2つある連なりは、後から作った段の題名にする
  const s0 = mk("土台を作る");
  const s1 = mk("壁を塗る");
  const s2 = mk("床を張る");
  setPrerequisites(s1.id, [s0.id], AI);
  setPrerequisites(s2.id, [s0.id], AI);
  const two = dependencyGraph({ project: "u637", groups: true }).chains!.find((r) => r.nodeIds.includes(s0.id))!;
  assert.deepEqual([two.title, two.labeled], ["床を張る", false]);
  assert.equal("chains" in dependencyGraph({ project: "u637", singles: true }), false);
  // 矢印が1本も無ければ、領域は空
  clear();
  mk("【枠】1");
  mk("【枠】2");
  const none = dependencyGraph({ groups: true });
  assert.deepEqual(none.chains, []);
  assert.equal(none.groups!.length, 1);
});

test("連なりの領域: 同じ【名前】の、矢印の無い段を取り込む(1件でも)。枠と単発には重ねて出さない", () => {
  clear();
  const a = mk("【店】1 売る物を決める");
  const b = mk("【店】2 店を開く");
  setPrerequisites(b.id, [a.id], AI);
  // 矢印の無い、同じ【名前】の段
  const loose = mk("【店】看板の案を考える");
  const looseBacklog = mk("【店】いつか通販もやる", { status: "backlog" });
  const looseDone = mk("【店】屋号を決める");
  updateTask(looseDone.id, { status: "done" }, "human");
  const looseArchived = mk("【店】やめた案");
  updateTask(looseArchived.id, { status: "archived" }, "human");
  // 別の【名前】の矢印の無い段は、今までどおり枠になる
  const p1 = mk("【練習】右手");
  const p2 = mk("【練習】左手");
  // 親子の束は、領域に取り込まない(親の名前で枠にする)
  const parent = mk("【店】開店の準備");
  const c1 = mk("レジを借りる", { parentId: parent.id });
  const c2 = mk("釣り銭を用意する", { parentId: parent.id });

  const g = dependencyGraph({ project: "u637", groups: true, singles: true });
  assert.equal(g.chains!.length, 1);
  const shop = g.chains![0];
  assert.deepEqual([shop.title, shop.nodeIds], ["店", [a.id, b.id]]);
  assert.deepEqual(shop.rest.map((n) => n.id), [loose.id, looseBacklog.id, parent.id], "作った順。Backlog の段も入る。済んだ段と Archive は出さない");
  assert.deepEqual([shop.total, shop.done], [2 + 4, 1], "矢印の無い段(済んだ段を含む。Archive は除く)も数える");
  assert.deepEqual(shop.rest.map((n) => [n.blocked, n.waiting, n.mine]), [[false, 0, true], [false, 0, true], [false, 0, true]]);
  // 取り込んだ段は、枠にも単発にも出さない
  assert.deepEqual(g.groups!.map((x) => x.key).sort(), ["label:練習", `parent:${parent.id}`].sort());
  assert.deepEqual(g.groups!.find((x) => x.kind === "parent")!.nodes.map((n) => n.id), [c1.id, c2.id]);
  assert.deepEqual(g.singles!.map((n) => n.id), [], "領域に入った【店】の段は、単発に出ない");
  assert.deepEqual(new Set(g.groups!.find((x) => x.key === "label:練習")!.nodes.map((n) => n.id)), new Set([p1.id, p2.id]));
  // 片付いた物も出す時は、済んだ段も領域の下の段に出す
  const all = dependencyGraph({ project: "u637", groups: true, includeDone: true }).chains![0];
  assert.deepEqual(all.rest.map((n) => n.id), [loose.id, looseBacklog.id, looseDone.id, parent.id]);
  assert.deepEqual([all.total, all.done], [6, 1]);
  // 親の題名が領域の名前と同じでも、親子の束は取り込まない(親子の枠は、題名から親タスクを開ける)
  clear();
  const k1 = mk("【祭】屋台を借りる");
  const k2 = mk("【祭】屋台を組む");
  setPrerequisites(k2.id, [k1.id], AI);
  const festival = mk("祭");
  const f1 = mk("のぼりを作る", { parentId: festival.id });
  const f2 = mk("景品を買う", { parentId: festival.id });
  const fg = dependencyGraph({ project: "u637", groups: true });
  assert.deepEqual([fg.chains![0].title, fg.chains![0].rest, fg.chains![0].total], ["祭", [], 2]);
  assert.deepEqual(fg.groups!.map((x) => [x.key, x.nodes.map((n) => n.id)]), [[`parent:${festival.id}`, [f1.id, f2.id]]]);
  // 1件だけでも取り込む(枠は2件以上が要るが、領域は、同じ計画を2か所に分けないための物)
  clear();
  const s1 = mk("【旅】宿を取る");
  const s2 = mk("【旅】切符を買う");
  setPrerequisites(s2.id, [s1.id], AI);
  const only = mk("【旅】持ち物を書き出す");
  const one = dependencyGraph({ project: "u637", groups: true, singles: true });
  assert.deepEqual(one.chains![0].rest.map((n) => n.id), [only.id]);
  assert.deepEqual([one.groups, one.singles], [[], []]);
  // 頼まない時は、今までどおり単発に出る
  assert.deepEqual(dependencyGraph({ project: "u637", singles: true }).singles!.map((n) => n.id), [only.id]);
});

test("連なりの領域: 同じ【名前】の連なりは、矢印でつながっていなくても1つの領域にまとめる(#649)。名前が題名の領域は別のまま", () => {
  clear();
  const a1 = mk("【店】仕入れ1");
  const b1 = mk("【店】宣伝1");
  const a2 = mk("【店】仕入れ2");
  setPrerequisites(a2.id, [a1.id], AI);
  const b2 = mk("【店】宣伝2");
  const b3 = mk("【店】宣伝3");
  setPrerequisites(b2.id, [b1.id], AI);
  setPrerequisites(b3.id, [b2.id], AI);
  updateTask(b1.id, { status: "done" }, "human");
  const loose = mk("【店】看板の案");
  // 題名が「店」の段で終わる、【名前】の無い連なり。名前は同じ「店」でも、まとめない
  const t1 = mk("下見をする");
  const t2 = mk("店");
  setPrerequisites(t2.id, [t1.id], AI);
  // 別の【名前】の連なりは、別の領域のまま
  const o1 = mk("【祭】屋台を借りる");
  const o2 = mk("【祭】屋台を組む");
  setPrerequisites(o2.id, [o1.id], AI);

  const g = dependencyGraph({ project: "u637", groups: true, includeDone: true });
  // 領域は、いちばん小さい番号の順に返す(矢印の表は作った順に読めないので、並べないと読むたびに変わる)
  assert.deepEqual(g.chains!.map((r) => [r.title, r.labeled, r.key]), [["店", true, `chain:${a1.seq}`], ["店", false, `chain:${t1.seq}`], ["祭", true, `chain:${o1.seq}`]], "【店】の連なり2本が、1つの領域になる");
  const shop = g.chains![0];
  const plain = g.chains![1];
  // 2本の連なりのカードを、番号の小さい順に持つ。キーは、領域のいちばん小さい番号
  assert.deepEqual(shop.nodeIds, [a1.id, b1.id, a2.id, b2.id, b3.id]);
  assert.equal(shop.key, `chain:${a1.seq}`);
  // 矢印の無い【店】の段は、まとめた領域に1度だけ入る
  assert.deepEqual(shop.rest.map((n) => n.id), [loose.id]);
  assert.deepEqual([shop.total, shop.done], [2 + 3 + 1, 1], "段の数と済みの数は、2本の連なりを足す");
  assert.deepEqual([plain.nodeIds, plain.rest, plain.total], [[t1.id, t2.id], [], 2]);
  // 連なりが何本あっても、キーは、領域のいちばん小さい番号になる。領域の順も、その番号の順
  clear();
  const pairs = ["山", "川", "森", "島", "谷"].map((name) => {
    const first = mk(`【${name}】下調べ`);
    return { name, first, chains: [[first]] as (typeof first)[][] };
  });
  for (let round = 0; round < 2; round++) {
    for (const pair of pairs) {
      const x1 = round === 0 ? pair.first : mk(`【${pair.name}】支度${round}`);
      const x2 = mk(`【${pair.name}】出かける${round}`);
      setPrerequisites(x2.id, [x1.id], AI);
      if (round === 0) pair.chains[0].push(x2);
      else pair.chains.push([x1, x2]);
    }
  }
  const hills = dependencyGraph({ project: "u637", groups: true }).chains!;
  assert.deepEqual(
    hills.map((r) => [r.title, r.key, r.nodeIds, r.total]),
    pairs.map((pair) => [pair.name, `chain:${pair.first.seq}`, pair.chains.flat().map((t) => t.id), 4])
  );
  // 【名前】の数が同じ連なり(名前は、番号の小さい段の物)も、その名前の領域にまとめる
  clear();
  const m1 = mk("【海】浮き輪を買う");
  const m2 = mk("【川】釣り竿を買う");
  setPrerequisites(m2.id, [m1.id], AI);
  const m3 = mk("【海】宿を取る");
  const m4 = mk("【海】電車を調べる");
  setPrerequisites(m4.id, [m3.id], AI);
  const sea = dependencyGraph({ project: "u637", groups: true }).chains!;
  assert.deepEqual(sea.map((r) => [r.title, r.nodeIds]), [["海", [m1.id, m2.id, m3.id, m4.id]]]);
  clear();
  // 同じ名前の領域が、題名から名前を付けた領域だけの時は、どこにも取り込まず、今までどおり枠にする
  const u1 = mk("荷物を詰める");
  const u2 = mk("駅へ行く");
  const u3 = mk("旅");
  setPrerequisites(u2.id, [u1.id], AI);
  setPrerequisites(u3.id, [u2.id], AI);
  const w1 = mk("【旅】宿を調べる");
  const w2 = mk("【旅】切符を調べる");
  const g2 = dependencyGraph({ project: "u637", groups: true });
  const trip = g2.chains!.find((r) => r.nodeIds.includes(u1.id))!;
  assert.deepEqual([trip.title, trip.labeled, trip.rest, trip.total], ["旅", false, [], 3]);
  assert.deepEqual(g2.groups!.map((x) => [x.key, x.nodes.map((n) => n.id)]), [["label:旅", [w1.id, w2.id]]]);
  // プロジェクトで絞ると、その中の連なりだけが領域になる
  mk("【よそ】1", { project: "other637" });
  assert.equal(dependencyGraph({ project: "other637", groups: true }).chains!.length, 0);
  assert.equal(dependencyGraph({ groups: true }).chains!.length, 1);
});

test("連なりの領域のカード: 見出しと同じ【名前】だけを外す。別の計画の【名前】は残す", () => {
  assert.equal(withoutPlanLabel("【発表】1 題を決める", "発表"), "1 題を決める");
  assert.equal(withoutPlanLabel("  【発表】  題を決める", "発表"), "題を決める");
  // 別の計画の名前は、見分ける手掛かりなので残す
  assert.equal(withoutPlanLabel("【旅】宿を取る", "発表"), "【旅】宿を取る");
  assert.equal(withoutPlanLabel("【発表会】会場を取る", "発表"), "【発表会】会場を取る");
  // 【名前】の無い題名と、頭に無い【名前】は、そのまま
  assert.equal(withoutPlanLabel("題を決める", "発表"), "題を決める");
  assert.equal(withoutPlanLabel("題を決める【発表】", "発表"), "題を決める【発表】");
  // 外すと空になる題名は、そのまま(カードの題名を空にしない)
  assert.equal(withoutPlanLabel("【発表】", "発表"), "【発表】");
  // 2つ目の【名前】は、題名の一部として残す
  assert.equal(withoutPlanLabel("【発表】【判断】題を決める", "発表"), "【判断】題を決める");
});

test("領域の組み立て: 置いた連なりを、領域ごとにまとめる。同じ領域の連なりは1つの領域の中に並べる(#649)", () => {
  type Card = { id: string; mine: boolean };
  type Src = { key: string; nodeIds: string[]; rest: Card[] };
  const n = (id: string, mine = false): Card => ({ id, mine });
  const laidA = { placed: [n("a1", true), n("a2")], width: 300, height: 80 };
  const laidB = { placed: [n("b1"), n("b2", true)], width: 200, height: 80 };
  const chainA: Src = { key: "chain:1", nodeIds: ["a1", "a2"], rest: [n("ar1", true), n("ar2")] };
  const chainB: Src = { key: "chain:5", nodeIds: ["b1", "b2"], rest: [] };
  const shape = (laid: { placed: Card[]; width: number; height: number }[], chains: Src[]) =>
    matchRegions(laid, chains).map((r) => [r.chain?.key ?? null, r.parts.map((part) => [part.placed.map((p) => p.id), part.width]), r.rest.map((p) => p.id), r.mine]);
  assert.deepEqual(shape([laidA, laidB], [chainB, chainA]), [
    ["chain:1", [[["a1", "a2"], 300]], ["ar1", "ar2"], 2],
    ["chain:5", [[["b1", "b2"], 200]], [], 1],
  ]);
  // サーバーが領域を返さない時(古い応答)は、名前なしで、置いた連なりを1つずつ返す(まとめない)
  assert.deepEqual(shape([laidA, laidB], []), [
    [null, [[["a1", "a2"], 300]], [], 1],
    [null, [[["b1", "b2"], 200]], [], 1],
  ]);
  // 同じ領域に入る連なりが2本ある時(同じ計画の2本。絞って2つに分かれた1本も同じ)は、1つの領域の中に、置いた順で並べる。
  // 矢印の無い段は1度だけ付け、あなたの番は、2本と矢印の無い段を足す
  const both: Src = { key: "chain:1", nodeIds: ["a1", "a2", "b1", "b2"], rest: [n("ar1", true), n("ar2")] };
  assert.deepEqual(shape([laidA, laidB], [both]), [["chain:1", [[["a1", "a2"], 300], [["b1", "b2"], 200]], ["ar1", "ar2"], 3]]);
  // 間に別の領域があっても、初めの連なりの位置にまとめる
  const laidC = { placed: [n("c1", true)], width: 120, height: 80 };
  const chainC: Src = { key: "chain:9", nodeIds: ["c1"], rest: [] };
  assert.deepEqual(shape([laidA, laidC, laidB], [chainC, both]), [
    ["chain:1", [[["a1", "a2"], 300], [["b1", "b2"], 200]], ["ar1", "ar2"], 3],
    ["chain:9", [[["c1"], 120]], [], 1],
  ]);
  // 連なりのカードが1枚も残らない領域は、矢印の無い段が残っている時だけ出す(連なりは空)
  assert.deepEqual(shape([laidB], [chainA, chainB]), [
    ["chain:5", [[["b1", "b2"], 200]], [], 1],
    ["chain:1", [], ["ar1", "ar2"], 1],
  ]);
  assert.deepEqual(matchRegions([], [chainB]), [], "カードも矢印の無い段も無い領域は出さない");
  assert.deepEqual(matchRegions([laidA], [chainA]).length, 1, "置いた連なりに付けた領域を、残りとして重ねて出さない");
});
