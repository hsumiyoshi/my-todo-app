/**
 * 秘書の画面の並び(#1486 の A)。
 * 人間は「日が経ってみたら、どういう情報があるのか・何をみたらいいのか・どう活かせばいいのか・秘書がどう動いてるのか分からなくなった」と書き、
 * 見本から A(1枚のまま、上を「あなたの番」にして残りを畳む)を選んだ(質問657)。
 * ここで確かめるのは、画面に足した2つの数(秘書の今週にした事・答えていない仕分けの下書き)。並びは e2e(scripts/e2e/cp1486.mjs)で見る
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { createTask } from "../lib/tasks";
import { weekDone } from "../lib/clone/week";
import { weekStart } from "../lib/clone/growth";
import { cloneState } from "../lib/clone/state";
import { proposeTriage, skipTriage, triageTargets } from "../lib/clone/triage";

const NOW = new Date("2026-12-17T10:00:00+09:00"); // 木曜。週は 12/14(月)から
const FROM = weekStart(NOW).toISOString();
const TO = new Date(weekStart(NOW).getTime() + 7 * 86_400_000).toISOString();
const IN = "2026-12-15T03:00:00.000Z";
const BEFORE = "2026-12-13T14:59:59.000Z"; // 日本時間 12/13 23:59:59(先週)
const AFTER = TO; // 次の週の始まり(含まない)

function reset() {
  const db = getDb();
  for (const t of ["clone_drafts", "clone_answers", "clone_asks", "stall_items", "stall_reports", "chat_proposals", "triage_drafts", "clone_runs"]) db.run(sql.raw(`DELETE FROM ${t}`));
  db.run(sql`DELETE FROM tasks`);
}

let n = 0;
function seed(at: string, kind = "judgment") {
  const db = getDb();
  // 下書きは、1つの質問・報告に1つ(target ごとに1行)
  const target = String(++n);
  db.run(sql`INSERT INTO clone_drafts (target_kind, target_id, task_id, ai, draft, reason, created_at) VALUES ('question', ${target}, 't', 'ai', '{}', '訳', ${at})`);
  db.run(sql`INSERT INTO clone_answers (question_id, task_id, kind, option, reason, at) VALUES (1, 't', 'k', 'A', '訳', ${at})`);
  db.run(sql`INSERT INTO clone_asks (text, why, created_at) VALUES ('聞く', '訳', ${at})`);
  const report = db.get<{ id: number }>(sql`INSERT INTO stall_reports (day, made_by, created_at) VALUES (${at.slice(0, 10)}, 'ai', ${at}) RETURNING id`)!.id;
  db.run(sql`INSERT INTO stall_items (report_id, pos, task_id, facts) VALUES (${report}, 1, 't', '1行')`);
  db.run(sql`INSERT INTO chat_proposals (conversation_id, message_id, title, assignee, created_at, kind) VALUES (1, 1, '札', 'human', ${at}, ${kind})`);
  db.run(sql`INSERT INTO triage_drafts (task_id, dest, why, created_at, status) VALUES ('t', 'later', '訳', ${at}, 'applied')`);
}

test("秘書の今週: 週の中に作った物だけを数える(先週の終わりと、次の週の始まりは入れない)", () => {
  reset();
  seed(IN);
  seed(BEFORE);
  seed(AFTER);
  assert.deepEqual(weekDone(FROM, TO), { drafts: 1, answers: 1, asks: 1, stall: 1, cards: 1, triage: 1 });
});

test("秘書の今週: 札は判断・振り分け・順番だけ。タスクを作る案(create)は秘書のした事に数えない", () => {
  reset();
  for (const kind of ["judgment", "route", "order", "create", "create"]) {
    getDb().run(sql`INSERT INTO chat_proposals (conversation_id, message_id, title, assignee, created_at, kind) VALUES (1, 1, '札', 'human', ${IN}, ${kind})`);
  }
  assert.equal(weekDone(FROM, TO).cards, 3);
});

test("秘書の画面の state: 今週の数は育ちの記録の先頭の週。答えていない仕分けの下書きを数え、外した物は数えない", () => {
  reset();
  const a = createTask({ title: "日付の無い用事A", status: "todo" }, "human");
  const b = createTask({ title: "日付の無い用事B", status: "todo" }, "human");
  const c = createTask({ title: "日付の無い用事C", status: "todo" }, "human");
  proposeTriage(
    [
      { seq: a.seq, dest: "week", why: "今週の目標に近い" },
      { seq: b.seq, dest: "later", why: "急がない" },
      { seq: c.seq, dest: "drop", why: "前の計画の残り" },
    ],
    triageTargets(NOW),
    null,
    NOW
  );
  skipTriage(c.id, "human", NOW);
  seed(IN);
  const st = cloneState(NOW);
  assert.equal(st.growth[0].from, FROM);
  assert.equal(st.growth[0].current, true);
  // 仕分けの下書きは、seed の1行と proposeTriage の3行(どれも今週に作った)
  assert.deepEqual(st.week, { drafts: 1, answers: 1, asks: 1, stall: 1, cards: 1, triage: 4 });
  assert.equal(st.triagePending, 2);
});
