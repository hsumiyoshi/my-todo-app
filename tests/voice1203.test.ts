/**
 * #1203 記録庫の週の集計に、聞き取りを添える。人間が案 C(数と、記録庫に渡す週の要点)を選んだ。
 * - 数: 録り始めた日(日本時間)ごとの会話の数・録った時間・Omi の分類ごとの件数・会話から作ったタスク
 * - 要点: 聞き取りAIが月曜に書く「記録庫に渡す週の要点」(voice_digests の kind = share)。金額と長い番号は断る
 * - 週の集計はどの AI も読むので、全文・題名・要約・話し手は渡さない。人間が「聞き取りを AI に渡す」を止めると、AI には null
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { getVoiceDb } from "../lib/voice/db";
import { addDigest, digestContext, listDigests, shareProblem } from "../lib/voice/store";
import { voiceWeek, NO_KIND } from "../lib/voice/week";
import { registerVoiceTools } from "../lib/voice/mcp";
import { MAX_LEN } from "../lib/voice/model";
import { getLifelogDb } from "../lib/lifelog/db";
import { aiWeekSummary, getWeeklySettings, saveWeeklySettings, weekSummary } from "../lib/lifelog/week";
import { getLifelog } from "../lib/chat/reads";
import { createTask, deleteTask } from "../lib/tasks";

const WEEK = "2031-07-07"; // 月曜
const NOW = new Date("2031-07-20T03:00:00Z");
const jst = (s: string) => new Date(`${s}+09:00`).toISOString();
const plus = (s: string, min: number) => new Date(Date.parse(`${s}+09:00`) + min * 60_000).toISOString();

const reset = () => {
  const db = getVoiceDb();
  db.run(sql`DELETE FROM voice_conversations`);
  db.run(sql`DELETE FROM voice_omi_summaries`);
  db.run(sql`DELETE FROM voice_digests`);
  getLifelogDb().run(sql`DELETE FROM lifelog_meta`);
};

/** 会話を1件置く。category を渡すと、Omi の要約(分類つき)も置く */
let n = 0;
const conv = (o: { start: string; min: number; state?: string; category?: string | null; tasks?: string[] }) => {
  n += 1;
  const omiId = o.category === undefined ? null : `o${n}`;
  getVoiceDb().run(sql`INSERT INTO voice_conversations (state, started_at, last_at, chars, title, summary, task_ids, omi_id, source, created_at)
    VALUES (${o.state ?? "processed"}, ${jst(o.start)}, ${plus(o.start, o.min)}, 10, ${"ひみつの題名" + n}, ${"ひみつの要約" + n}, ${JSON.stringify(o.tasks ?? [])},
      ${omiId}, ${omiId ? "omi" : "live"}, ${jst(o.start)})`);
  if (omiId) {
    getVoiceDb().run(sql`INSERT INTO voice_omi_summaries (omi_id, started_at, finished_at, title, overview, category, received_at)
      VALUES (${omiId}, ${jst(o.start)}, ${plus(o.start, o.min)}, ${"ひみつの Omi の題名" + n}, ${"ひみつの Omi の要約" + n}, ${o.category}, ${jst(o.start)})`);
  }
};

test("数: 録り始めた日(日本時間)ごとに数える。取り込んだ下書き・週の外・消したタスクは入れない", () => {
  reset();
  const t1 = createTask({ title: "V1203 予約する", status: "inbox" }, "human");
  const t2 = createTask({ title: "V1203 送る", status: "inbox" }, "human");
  const t3 = createTask({ title: "V1203 調べる", status: "inbox" }, "human");
  const gone = createTask({ title: "V1203 消す", status: "inbox" }, "human");
  deleteTask(gone.id, "human");
  // 月曜の 0:30(日本時間)は、世界時では前の日。日本時間の月曜に数える
  // 少ない分類(家族)を先に置き、多い順に並べ直すのを確かめる
  conv({ start: "2031-07-07T00:30:00", min: 30, category: "family", tasks: [t2.id, t1.id] });
  conv({ start: "2031-07-07T10:00:00", min: 15.5, category: "work", tasks: [t1.id] });
  conv({ start: "2031-07-07T18:00:00", min: 4, category: "business" });
  conv({ start: "2031-07-08T09:00:00", min: 60, state: "merged", category: "work", tasks: [t3.id] });
  conv({ start: "2031-07-09T20:00:00", min: 10, tasks: [gone.id] });
  conv({ start: "2031-07-06T23:50:00", min: 5, category: "work" });
  conv({ start: "2031-07-13T23:30:00", min: 20, category: "no-such-kind", tasks: [t3.id] });
  conv({ start: "2031-07-14T00:10:00", min: 5, category: "work" });

  const v = voiceWeek(WEEK);
  assert.deepEqual(
    v.days.map((d) => d.day),
    ["2031-07-07", "2031-07-08", "2031-07-09", "2031-07-10", "2031-07-11", "2031-07-12", "2031-07-13"],
  );
  const [mon, tue, wed, , , , sun] = v.days;
  assert.equal(mon.conversations, 3, "月曜の0:30も月曜に数える。前の週の日曜23:50は数えない");
  assert.equal(mon.minutes, 50, "30分 + 15分30秒 + 4分 = 49.5分を丸める");
  assert.deepEqual(Object.entries(mon.kinds), [["仕事", 2], ["家族", 1]], "work と business は同じ「仕事」。多い順(置いた順は家族が先)");
  assert.deepEqual(mon.tasks, [{ id: t1.id, seq: t1.seq }, { id: t2.id, seq: t2.seq }], "番号の順。同じタスクは1回");
  assert.equal(tue.conversations, 0, "Omi の会話に取り込んだ下書き(merged)は数えない");
  assert.deepEqual(tue.tasks, []);
  assert.equal(wed.conversations, 1);
  assert.deepEqual(wed.kinds, { [NO_KIND]: 1 }, "Omi の要約が無い会話は「分類なし」");
  assert.deepEqual(wed.tasks, [], "消したタスクは入れない");
  assert.equal(sun.conversations, 1, "日曜の23:30は入り、次の月曜の0:10は入らない");
  assert.deepEqual(sun.kinds, { その他: 1 }, "日本語の名前が無い分類は「その他」");

  assert.equal(v.total.conversations, 5);
  assert.equal(v.total.minutes, 50 + 10 + 20, "週の合計は、日ごとの数を足す");
  assert.deepEqual(v.total.kinds, { 仕事: 2, 家族: 1, [NO_KIND]: 1, その他: 1 });
  assert.equal(Object.keys(v.total.kinds)[0], "仕事", "多い順");
  assert.deepEqual(
    v.total.tasks.map((t) => t.seq),
    [t1.seq, t2.seq, t3.seq],
  );
  assert.equal(v.points, null, "要点がまだ無い週は null");
  const text = JSON.stringify(v);
  assert.ok(!text.includes("ひみつ"), "会話の題名・要約と Omi の題名・要約は返さない(どの AI も読むため)");
});

test("要点: 記録庫に渡す週の要点は月曜から。金額と長い番号は断る。タスクの番号・日付・歩数は書ける", () => {
  reset();
  assert.throws(() => addDigest({ kind: "share", period_start: "2031-07-08", text: "x" }, "ai:claude-code:voice"), /記録庫に渡す週の要点は、月曜の日付から/);
  for (const [bad, what] of [
    ["展示会の費用は3万円と会話で出た", "金額"],
    ["時給 1,500 円の話", "金額"],
    ["$120 の部品", "金額"],
    ["￥５００の差", "金額"],
    ["20 USD", "金額"],
    ["連絡先 090-1234-5678", "番号"],
    ["口座 12345678", "番号"],
  ] as const) {
    assert.equal(shareProblem(bad), what, bad);
    assert.throws(() => addDigest({ kind: "share", period_start: WEEK, text: bad }, "ai:claude-code:voice"), new RegExp(`${what}を書かずに`), bad);
  }
  for (const ok of ["#1203 を作った。2026-12-08 に見直すと会話で出た", "8,000歩の日が2日。2万歩の話", "12/8 と 12/13 に予定の話"]) {
    assert.equal(shareProblem(ok), null, ok);
  }
  assert.throws(() => addDigest({ kind: "share", period_start: WEEK, text: "あ".repeat(MAX_LEN.share + 1) }, "ai:claude-code:voice"), /1000字まで/);
  assert.ok(addDigest({ kind: "week", period_start: WEEK, text: "あ".repeat(MAX_LEN.share + 1) }, "ai:claude-code:voice"), "1週の振り返りは長く書ける");

  addDigest({ kind: "day", period_start: WEEK, text: "月曜のまとめ\n(タスク無し)の行は無し" }, "ai:claude-code:voice");
  const body = "仕事の相手と、展示会の準備の話が多かった。\n#1203 を作った。";
  const saved = addDigest({ kind: "share", period_start: WEEK, text: body }, "ai:claude-code:voice");
  assert.equal(saved.periodEnd, "2031-07-13");
  assert.equal(voiceWeek(WEEK).points?.text, body, "週の集計に載る");
  assert.deepEqual(
    listDigests().map((d) => d.kind).sort(),
    ["day", "week"],
    "聞き取りの画面には出さない(記録庫の週の集計に出す)",
  );
  const ctx = digestContext("share", WEEK);
  assert.equal(ctx.periodEnd, "2031-07-13");
  assert.deepEqual(ctx.dayDigests.map((d) => d.text), ["月曜のまとめ\n(タスク無し)の行は無し"], "その週の1日のまとめも材料にする");
  assert.equal(ctx.existing?.text, body);
});

test("設定: 聞き取りを AI に渡すは既定で入。止めると AI の口と受付には null。人間の画面には出す", () => {
  reset();
  conv({ start: "2031-07-08T09:00:00", min: 12, category: "work" });
  assert.equal(getWeeklySettings().voiceShare, true, "人間が案 C を選んだので、既定で渡す");
  assert.throws(() => saveWeeklySettings({ voiceShare: "no" }), /voiceShare は true か false/);
  assert.equal(aiWeekSummary(WEEK, NOW).voice?.total.conversations, 1);
  assert.equal((JSON.parse(getLifelog({ week: WEEK })) as { voice: unknown }).voice !== null, true, "受付にも渡す");

  saveWeeklySettings({ voiceShare: false });
  assert.equal(getWeeklySettings().voiceShare, false);
  assert.equal(aiWeekSummary(WEEK, NOW).voice, null, "止めると、AI の口には渡さない");
  assert.equal((JSON.parse(getLifelog({ week: WEEK })) as { voice: unknown }).voice, null, "受付にも渡さない");
  assert.equal(weekSummary(WEEK, NOW).voice?.total.conversations, 1, "人間の画面には、いつも出す");
  assert.ok(aiWeekSummary(WEEK, NOW).days.length === 7, "ほかの数はそのまま渡す");
});

test("MCP: 聞き取りAIが share を書き、材料を読める。道具の形も share を受ける", async () => {
  reset();
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }>>();
  const metas = new Map<string, { inputSchema: Record<string, { safeParse: (v: unknown) => { success: boolean } }> }>();
  const server = {
    registerTool: (name: string, meta: never, fn: never) => {
      tools.set(name, fn);
      metas.set(name, meta);
    },
  };
  const call = (actor: string, name: string, args: Record<string, unknown>) => {
    tools.clear();
    registerVoiceTools(server as never, { actor: () => actor });
    return tools.get(name)!(args);
  };
  const added = await call("ai:claude-code:voice", "voice_add_digest", { kind: "share", period_start: WEEK, text: "話題は展示会" });
  assert.ok(!added.isError);
  assert.equal(JSON.parse(added.content[0].text).digest.kind, "share");
  const refused = await call("ai:claude-code:app-dev", "voice_add_digest", { kind: "share", period_start: WEEK, text: "x" });
  assert.ok(refused.isError, "開発AIは書けない");
  const ctx = JSON.parse((await call("ai:claude-code:private", "voice_digest_context", { kind: "share", period_start: WEEK })).content[0].text);
  assert.equal(ctx.existing.text, "話題は展示会");
  for (const name of ["voice_add_digest", "voice_digest_context"]) {
    assert.equal(metas.get(name)!.inputSchema.kind.safeParse("share").success, true, `${name} は share を受ける`);
    assert.equal(metas.get(name)!.inputSchema.kind.safeParse("month").success, false);
  }
});
