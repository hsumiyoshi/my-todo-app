/** #346: タイムラインの「空きに詰める」。選んだ範囲の空きに、候補を見積もりの長さで並べる */
import { test } from "node:test";
import assert from "node:assert/strict";
import { busyOf, fillable, fillOrder, fillRank, planFill, type FillTask } from "../lib/fillGaps";

const TODAY = "2026-10-25";
const TOMORROW = "2026-10-26";
let n = 0;
const task = (over: Partial<FillTask> = {}): FillTask => ({
  id: `t${++n}`,
  status: "todo",
  dueDate: null,
  scheduledDate: null,
  priority: null,
  estimateMin: null,
  timeBlockStart: null,
  timeBlockEnd: null,
  assigneeType: "human",
  waitingFor: null,
  ...over,
});
const h = (hh: number, mm = 0) => hh * 60 + mm;
const spans = (slots: ReturnType<typeof planFill>) => slots.map((s) => [s.task.id, s.startMin, s.endMin]);

test("詰める候補: 自分の Todo と作業中だけ。Inbox・Backlog・判断待ち・他者待ち・完了・AI担当は詰めない", () => {
  assert.equal(fillable(task(), TODAY, TODAY), true);
  assert.equal(fillable(task({ status: "doing" }), TODAY, TODAY), true);
  for (const status of ["inbox", "backlog", "waiting", "done", "archived"]) {
    assert.equal(fillable(task({ status }), TODAY, TODAY), false, status);
  }
  assert.equal(fillable(task({ waitingFor: "税理士" }), TODAY, TODAY), false, "他者待ち");
  assert.equal(fillable(task({ assigneeType: "ai" }), TODAY, TODAY), false, "AI担当");
});

test("詰める候補: 別の日に予定や時刻がある物は動かさない。過ぎた日のやり残しは詰める", () => {
  assert.equal(fillable(task({ scheduledDate: TODAY }), TODAY, TODAY), true, "その日の予定");
  assert.equal(fillable(task({ scheduledDate: "2026-10-20" }), TODAY, TODAY), true, "過ぎた予定");
  assert.equal(fillable(task({ scheduledDate: TOMORROW }), TODAY, TODAY), false, "先の日の予定");
  assert.equal(fillable(task({ scheduledDate: TODAY }), TOMORROW, TODAY), false, "明日を組む時、今日の予定は動かさない");
  assert.equal(fillable(task({ timeBlockStart: `${TODAY}T10:00:00` }), TODAY, TODAY), false, "その日に置いてある物");
  assert.equal(fillable(task({ timeBlockStart: `${TOMORROW}T10:00:00` }), TODAY, TODAY), false, "先の日に時刻がある物");
  assert.equal(fillable(task({ timeBlockStart: "2026-10-20T10:00:00" }), TODAY, TODAY), true, "過ぎた日の時刻");
});

test("詰める候補: 先の日には作業中を詰めない(置くと作業中が解ける。#275)", () => {
  assert.equal(fillable(task({ status: "doing" }), TOMORROW, TODAY), false);
  assert.equal(fillable(task({ status: "todo" }), TOMORROW, TODAY), true);
});

test("並べる順: 締切の近い物(3日以内・過ぎた物を含む) → その日の予定 → 作業中 → そのほか", () => {
  assert.equal(fillRank(task({ dueDate: "2026-10-20" }), TODAY, TODAY), 0, "締切超過");
  assert.equal(fillRank(task({ dueDate: "2026-10-28" }), TODAY, TODAY), 0, "3日後");
  assert.equal(fillRank(task({ dueDate: "2026-10-29" }), TODAY, TODAY), 3, "4日後は近くない");
  assert.equal(fillRank(task({ scheduledDate: TODAY }), TODAY, TODAY), 1);
  assert.equal(fillRank(task({ scheduledDate: "2026-10-20" }), TODAY, TODAY), 1, "今日を組む時のやり残し");
  assert.equal(fillRank(task({ scheduledDate: "2026-10-20" }), TOMORROW, TODAY), 3, "明日を組む時のやり残しは、その日の予定に数えない");
  assert.equal(fillRank(task({ status: "doing" }), TODAY, TODAY), 2);
  assert.equal(fillRank(task(), TODAY, TODAY), 3);
  // 締切は「組む日」から数える
  assert.equal(fillRank(task({ dueDate: "2026-10-29" }), TOMORROW, TODAY), 0);
});

test("並べる順: 締切の近い物は締切順、ほかの段は優先度 → 締切の順。同じなら元の並び", () => {
  const later = task({ dueDate: "2026-10-27", priority: 1 });
  const sooner = task({ dueDate: "2026-10-26", priority: 3 });
  const p2 = task({ priority: 2 });
  const p1 = task({ priority: 1 });
  const none1 = task();
  const none2 = task();
  const sched = task({ scheduledDate: TODAY, priority: 4 });
  const dueFar = task({ priority: 2, dueDate: "2026-11-30" });
  assert.deepEqual(
    fillOrder([none1, p2, later, none2, sched, dueFar, p1, sooner], TODAY, TODAY).map((t) => t.id),
    [sooner, later, sched, p1, dueFar, p2, none1, none2].map((t) => t.id)
  );
});

test("置き方: 範囲の空きに、見積もり(無ければ60分)の長さで順に置く", () => {
  const a = task({ estimateMin: 30 });
  const b = task();
  const c = task({ estimateMin: 45 });
  assert.deepEqual(spans(planFill([a, b, c], [], h(9), h(11))), [
    [a.id, h(9), h(9, 30)],
    [b.id, h(9, 30), h(10, 30)],
  ], "c は残りの30分に入らない");
});

test("置き方: 置いてある予定とは重ねず、入らない長さの物は飛ばして後の候補を試す", () => {
  const big = task({ estimateMin: 240 });
  const a = task({ estimateMin: 30 });
  const b = task({ estimateMin: 45 });
  const c = task({ estimateMin: 60 });
  const busy: [number, number][] = [[h(10), h(10, 30)]];
  assert.deepEqual(spans(planFill([big, a, b, c], busy, h(9), h(13))), [
    [a.id, h(9), h(9, 30)],
    [b.id, h(10, 30), h(11, 15)],
    [c.id, h(11, 15), h(12, 15)],
  ]);
  // 後の短い物は、前の候補が入らなかった早い空きにも入る
  const d = task({ estimateMin: 30 });
  assert.deepEqual(spans(planFill([c, d], busy, h(9, 30), h(12))), [
    [d.id, h(9, 30), h(10)],
    [c.id, h(10, 30), h(11, 30)],
  ]);
  // どの空きにも入らない物は置かない
  assert.deepEqual(spans(planFill([b, d], busy, h(9, 30), h(11))), [[d.id, h(9, 30), h(10)]]);
});

test("置き方: 始まりは15分刻みに切り上げる(置いてある予定の終わりが半端でも)", () => {
  const a = task({ estimateMin: 30 });
  const b = task({ estimateMin: 30 });
  assert.deepEqual(spans(planFill([a, b], [[h(9), h(9, 20)]], h(9), h(11))), [
    [a.id, h(9, 30), h(10)],
    [b.id, h(10), h(10, 30)],
  ]);
  assert.deepEqual(spans(planFill([a], [], h(10, 7), h(11))), [[a.id, h(10, 15), h(10, 45)]]);
  // 切り上げた分で入らなくなる空き(9:20〜10:00 に40分)には置かない。置くと次の予定に重なる
  const forty = task({ estimateMin: 40 });
  assert.deepEqual(spans(planFill([forty], [[h(9), h(9, 20)], [h(10), h(11)]], h(9), h(12))), [[forty.id, h(11), h(11, 40)]]);
});

test("置き方: 範囲が空・逆さなら何も置かない。終わりは24:00で止める", () => {
  const a = task({ estimateMin: 30 });
  assert.deepEqual(planFill([a], [], h(11), h(11)), []);
  assert.deepEqual(planFill([a], [], h(11), h(10)), []);
  assert.deepEqual(spans(planFill([a, task({ estimateMin: 30 })], [], h(23, 30), h(26))), [[a.id, h(23, 30), h(24)]]);
});

test("置き方: 範囲をまたぐ予定・範囲を覆う予定も避ける", () => {
  const a = task({ estimateMin: 30 });
  assert.deepEqual(spans(planFill([a], [[h(8), h(9, 30)]], h(9), h(11))), [[a.id, h(9, 30), h(10)]]);
  assert.deepEqual(planFill([a], [[h(8), h(12)]], h(9), h(11)), []);
  assert.deepEqual(spans(planFill([a], [[h(10, 45), h(12)]], h(10), h(11))), [[a.id, h(10), h(10, 30)]]);
});

test("置いてある予定の時間: その日の物だけ。終わりの無い物・終わりが別の日の物は60分で数える", () => {
  const busy = busyOf(
    [
      task({ timeBlockStart: `${TODAY}T10:00:00`, timeBlockEnd: `${TODAY}T10:45:00` }),
      task({ timeBlockStart: `${TODAY}T13:00:00` }),
      task({ timeBlockStart: `${TODAY}T23:30:00`, timeBlockEnd: `${TOMORROW}T00:30:00` }),
      task({ timeBlockStart: `${TOMORROW}T10:00:00`, timeBlockEnd: `${TOMORROW}T11:00:00` }),
      task(),
    ],
    TODAY
  );
  assert.deepEqual(busy, [
    [h(10), h(10, 45)],
    [h(13), h(14)],
    [h(23, 30), h(24, 30)],
  ]);
});
