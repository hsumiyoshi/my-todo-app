/**
 * 状態遷移の副作用を「誰が × どの遷移か」の総当たりで確かめる。
 * 片側の経路だけを直して、もう片側が残るバグ(6回目のレビュー)を防ぐ
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { planTransition } from "../lib/transitions";

const NOW = "2026-10-05T03:00:00.000Z";
const RECENT = "2026-10-05T02:00:00.000Z";
const STATUSES = ["inbox", "backlog", "todo", "doing", "waiting", "waiting_ext", "done", "archived"];
const ACTORS = ["human", "ai:claude-code:alpha", "system"];

const base = {
  status: "todo",
  claimedBy: null as string | null,
  claimedAt: null as string | null,
  waitingFor: null as string | null,
  assigneeType: "ai",
};

test("総当たり: どの遷移・どの actor でも、doing 以外へ移れば占有が外れる", () => {
  for (const from of STATUSES) {
    for (const to of STATUSES) {
      if (from === to || to === "doing") continue;
      for (const actor of ACTORS) {
        const plan = planTransition({
          existing: { ...base, status: from, claimedBy: "ai:claude-code:beta", claimedAt: RECENT },
          next: { status: to },
          actor,
          now: NOW,
        });
        assert.equal(plan.changes.claimedBy, null, `${actor}: ${from} → ${to}`);
      }
    }
  }
});

test("総当たり: 判断待ちを抜けたら、誰が動かしても質問を取り下げ、「質問: …」を消す", () => {
  for (const to of STATUSES) {
    if (to === "waiting") continue;
    for (const actor of ACTORS) {
      const plan = planTransition({
        existing: { ...base, status: "waiting", waitingFor: "質問: AとBどちら?" },
        next: { status: to },
        actor,
        now: NOW,
      });
      assert.equal(plan.after.withdrawQuestions, true, `${actor}: waiting → ${to}`);
      assert.equal(plan.changes.waitingFor, null, `${actor}: waiting → ${to}`);
    }
  }
});

test("doing への遷移: AIは占有する。人間・自動は占有しない(AIはまだ着手していない)", () => {
  for (const from of STATUSES.filter((s) => s !== "doing")) {
    const ai = planTransition({ existing: { ...base, status: from }, next: { status: "doing" }, actor: "ai:claude-code:alpha", now: NOW });
    assert.equal(ai.changes.claimedBy, "ai:claude-code:alpha");
    assert.equal(ai.autoClaimed, true);
    for (const actor of ["human", "system"]) {
      const p = planTransition({ existing: { ...base, status: from }, next: { status: "doing" }, actor, now: NOW });
      assert.equal(p.autoClaimed, false, `${actor}: ${from} → doing`);
      assert.ok(!("claimedBy" in p.changes), `${actor}: ${from} → doing`);
    }
  }
});

test("完了と完了の取り消しは、誰がやっても同じ記録になる", () => {
  for (const actor of ACTORS) {
    const done = planTransition({ existing: { ...base, status: "doing" }, next: { status: "done" }, actor, now: NOW });
    assert.equal(done.changes.completedAt, NOW);
    assert.equal(done.changes.completedBy, actor);
    assert.equal(done.changes.reviewedAt, null);
    assert.equal(done.after.completed, true);
    const back = planTransition({ existing: { ...base, status: "done" }, next: { status: "todo" }, actor, now: NOW });
    assert.equal(back.changes.completedAt, null);
    assert.equal(back.after.reopened, true);
  }
});

test("人間が判断待ち以外から完了にした時も、残った質問を取り下げる", () => {
  const p = planTransition({ existing: { ...base, status: "doing" }, next: { status: "done" }, actor: "human", now: NOW });
  assert.equal(p.after.withdrawQuestions, true);
});

test("占有者自身の更新は占有を延ばし、他人の更新は延ばさない", () => {
  const mine = planTransition({
    existing: { ...base, status: "doing", claimedBy: "ai:claude-code:alpha", claimedAt: RECENT },
    next: {},
    actor: "ai:claude-code:alpha",
    now: NOW,
  });
  assert.equal(mine.changes.claimedAt, NOW);
  const other = planTransition({
    existing: { ...base, status: "doing", claimedBy: "ai:claude-code:alpha", claimedAt: RECENT },
    next: {},
    actor: "human",
    now: NOW,
  });
  assert.ok(!("claimedAt" in other.changes));
});

test("担当が人間に移ったら占有を外す", () => {
  const p = planTransition({
    existing: { ...base, status: "doing", claimedBy: "ai:claude-code:alpha", claimedAt: RECENT },
    next: { assigneeType: "human" },
    actor: "human",
    now: NOW,
  });
  assert.equal(p.changes.claimedBy, null);
});

test("他者待ちの待ち相手(質問ではない)は消さない", () => {
  const p = planTransition({
    existing: { ...base, status: "waiting", waitingFor: "質問: 催促する?" },
    next: { status: "waiting_ext", waitingFor: "田中さんの見積もり" },
    actor: "human",
    now: NOW,
  });
  assert.ok(!("waitingFor" in p.changes));
});

test("総当たり: 完了の記録を消すのは「完了・Archive → それ以外」だけ。次回分の取り消しも同じ条件", () => {
  const closed = (s: string) => s === "done" || s === "archived";
  for (const from of STATUSES) {
    for (const to of STATUSES) {
      if (from === to) continue;
      for (const actor of ACTORS) {
        const p = planTransition({
          existing: { ...base, status: from, completedAt: closed(from) ? RECENT : null },
          next: { status: to },
          actor,
          now: NOW,
        });
        const label = `${actor}: ${from} → ${to}`;
        const clears = closed(from) && !closed(to);
        assert.equal(p.after.reopened, clears, label);
        if (clears) assert.equal(p.changes.completedAt, null, label);
        if (from === "done" && to === "archived") assert.ok(!("completedAt" in p.changes), label);
        // 完了は「完了にした」時だけ。Archive から完了に戻すだけなら記録し直さない
        assert.equal(p.after.completed, to === "done" && from !== "archived", label);
      }
    }
  }
});

test("Archive にした未完了の物を完了にしたら、完了として記録する", () => {
  const p = planTransition({ existing: { ...base, status: "archived" }, next: { status: "done" }, actor: "human", now: NOW });
  assert.equal(p.changes.completedAt, NOW);
  assert.equal(p.after.completed, true);
});

test("AIが作業中を宣言したら、既に作業中でも占有する。自分の占有中なら延ばすだけ", () => {
  const other = planTransition({ existing: { ...base, status: "doing" }, next: { status: "doing" }, actor: "ai:claude-code:alpha", now: NOW });
  assert.equal(other.changes.claimedBy, "ai:claude-code:alpha");
  assert.equal(other.autoClaimed, true);
  assert.equal(other.statusChanged, false);
  const mine = planTransition({
    existing: { ...base, status: "doing", claimedBy: "ai:claude-code:alpha", claimedAt: RECENT },
    next: { status: "doing" },
    actor: "ai:claude-code:alpha",
    now: NOW,
  });
  assert.equal(mine.autoClaimed, false);
  assert.equal(mine.changes.claimedAt, NOW);
  // 状態に触れない更新では占有しない(説明を直しただけで占有を奪わない)
  const edit = planTransition({ existing: { ...base, status: "doing" }, next: {}, actor: "ai:claude-code:alpha", now: NOW });
  assert.equal(edit.autoClaimed, false);
});
