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
  // 矢印のある段は、図の側に出る(枠には入れない)
  const linkedA = mk("【くすのき】5 発表の場所を決める");
  const linkedB = mk("【くすのき】6 発表する");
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
