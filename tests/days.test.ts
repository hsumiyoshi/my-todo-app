import "./setup";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { getDb, resetDbForTests } from "../lib/db";
import {
  addDays,
  askWhy,
  baseMime,
  duePoints,
  getDay,
  giveFeedback,
  jstNow,
  pendingWork,
  prepareQuestion,
  requiredKinds,
  saveRecording,
  setCondition,
  submit,
  ValidationError,
} from "../lib/days";

const audio = (n = 100, mime = "audio/mp4") => ({ data: Buffer.alloc(n, 1), mime, durationMs: 61_000 });
const throwsWith = (fn: () => unknown, re: RegExp) => assert.throws(fn, (e: unknown) => e instanceof ValidationError && re.test(e.message));
const D = "2026-10-16";

beforeEach(() => {
  resetDbForTests();
  getDb();
});

/** 要点を1つ作る(前の日の返りで残した物) */
function seedPoint(): number {
  prepareQuestion({ date: "2026-10-10", question: "前の問い", material: "work" });
  saveRecording("2026-10-10", "answer", audio());
  submit("2026-10-10");
  askWhy("2026-10-10", "なぜ?");
  saveRecording("2026-10-10", "why", audio());
  submit("2026-10-10");
  giveFeedback("2026-10-10", { summary: "要点", newPoint: { text: "単一障害点は前もって潰す", cue: "障害に強い構成", due: D } });
  return (getDb().prepare("SELECT id FROM points").get() as { id: number }).id;
}

test("日付: 日本の日付と時、日の足し算", () => {
  assert.deepEqual(jstNow(new Date("2026-10-16T10:30:00Z")), { date: "2026-10-16", hour: 19 });
  assert.deepEqual(jstNow(new Date("2026-10-16T15:30:00Z")), { date: "2026-10-17", hour: 0 });
  assert.equal(addDays("2026-10-31", 1), "2026-11-01");
});

test("問い: 用意すると ready。材料・空の問い・日付の誤りは断る。答え始める前なら書き直せる", () => {
  const day = prepareQuestion({ date: D, question: "この構成で、1つ壊れたら全部止まる所はどこ?", material: "work", source: "AWS Well-Architected" });
  assert.equal(day.status, "ready");
  assert.equal(day.materialLabel, "仕事の専門");
  throwsWith(() => prepareQuestion({ date: D, question: "x", material: "anime" }), /材料の種類/);
  throwsWith(() => prepareQuestion({ date: D, question: "  ", material: "work" }), /問いが空/);
  throwsWith(() => prepareQuestion({ date: "2026/10/16", question: "x", material: "work" }), /YYYY-MM-DD/);
  assert.equal(prepareQuestion({ date: D, question: "書き直した問い", material: "news" }).question, "書き直した問い");
  saveRecording(D, "answer", audio());
  throwsWith(() => prepareQuestion({ date: D, question: "また書き直す", material: "news" }), /答え始めた日/);
});

test("ふつうの日: 言い直しと答えを送る → 「なぜ」→ 答える → 返り。要点は次の日を決める", () => {
  const pid = seedPoint();
  prepareQuestion({ date: D, question: "今日の問い", material: "book", recallPointId: pid });
  const day = getDay(D)!;
  assert.equal(day.recallCue, "障害に強い構成");
  assert.deepEqual(requiredKinds(day), ["recall", "answer"]);
  saveRecording(D, "answer", audio());
  throwsWith(() => submit(D), /言い直し/);
  saveRecording(D, "recall", audio());
  assert.equal(submit(D).status, "waiting_why");
  assert.equal(getDay(D)!.condition, "normal");
  throwsWith(() => saveRecording(D, "answer", audio()), /送った後は/);
  throwsWith(() => giveFeedback(D, { summary: "早すぎ" }), /答えがそろった日だけ/);
  assert.equal(askWhy(D, "なぜそれが一番大事だと考えた?").status, "why_ready");
  throwsWith(() => submit(D), /「なぜ」への答え/);
  saveRecording(D, "why", audio());
  assert.equal(submit(D).status, "waiting_feedback");
  const done = giveFeedback(D, {
    summary: "結論を先に言えた",
    notes: ["「〜的な」を減らす", "主語を先に", "文を短く"],
    techniques: ["数字で示す"],
    metrics: { seconds: 62.4, charsPerMin: 301.26, pauses: 4, fillers: 7 },
    transcripts: { recall: "言い直し", answer: "答え", why: "理由" },
    reviewedPoint: { id: pid, due: "2026-10-20" },
  });
  assert.equal(done.status, "done");
  assert.equal(done.feedback?.metrics.charsPerMin, 301.3);
  assert.equal(done.feedback?.transcripts?.why, "理由");
  assert.deepEqual(duePoints(D), []);
  assert.equal(duePoints("2026-10-20")[0].reviews, 1);
});

test("寝不足の日: 言い直しだけで、「なぜ」を飛ばして返りへ。要点が無ければ答えだけ", () => {
  const pid = seedPoint();
  prepareQuestion({ date: D, question: "今日の問い", material: "news", recallPointId: pid });
  setCondition(D, "tired");
  assert.deepEqual(requiredKinds(getDay(D)!), ["recall"]);
  saveRecording(D, "recall", audio());
  assert.equal(submit(D).status, "waiting_feedback");
  throwsWith(() => askWhy(D, "なぜ"), /答えが届いた日だけ/);
  throwsWith(() => setCondition(D, "good"), /調子を変えられません/);

  prepareQuestion({ date: "2026-10-17", question: "要点の無い日", material: "work" });
  setCondition("2026-10-17", "tired");
  assert.deepEqual(requiredKinds(getDay("2026-10-17")!), ["answer"]);
  throwsWith(() => setCondition("2026-10-17", "sleepy"), /調子は/);
});

test("録音: 種類・空・大きすぎる物は断る。codecs は外す。録り直すと置き換わる", () => {
  prepareQuestion({ date: D, question: "問い", material: "work" });
  throwsWith(() => saveRecording(D, "answer", audio(10, "video/mp4")), /音声の種類/);
  throwsWith(() => saveRecording(D, "answer", audio(0)), /空です/);
  throwsWith(() => saveRecording(D, "answer", audio(10_000_001)), /大きすぎます/);
  throwsWith(() => saveRecording(D, "recall", audio()), /今は送れません/);
  throwsWith(() => saveRecording("2026-10-01", "answer", audio()), /まだ届いていません/);
  assert.equal(baseMime("audio/webm;codecs=opus"), "audio/webm");
  saveRecording(D, "answer", audio(50, "audio/webm;codecs=opus"));
  const second = saveRecording(D, "answer", audio(80, "audio/mp4"));
  const recs = getDay(D)!.recordings;
  assert.equal(recs.length, 1);
  assert.deepEqual([second.bytes, second.mime, second.durationMs], [80, "audio/mp4", 61000]);
});

test("返り: 指摘は3つまで。知らない要点は断り、返りも書かない", () => {
  prepareQuestion({ date: D, question: "問い", material: "work" });
  setCondition(D, "tired");
  saveRecording(D, "answer", audio());
  submit(D);
  throwsWith(() => giveFeedback(D, { summary: "x", notes: ["1", "2", "3", "4"] }), /3つまで/);
  throwsWith(() => giveFeedback(D, { summary: "x", metrics: { fillers: -1 } }), /0以上/);
  throwsWith(() => giveFeedback(D, { summary: "x", reviewedPoint: { id: 999, due: D } }), /要点が見つかりません/);
  assert.equal(getDay(D)!.status, "waiting_feedback");
});

test("セッションの仕事: 今日の問いが無ければ頼む。明日の分は18時から。「なぜ」と返りの待ちも並べる", () => {
  const morning = new Date("2026-10-16T00:00:00Z"); // 日本の9時
  const evening = new Date("2026-10-16T10:00:00Z"); // 日本の19時
  assert.deepEqual(pendingWork(morning), [{ kind: "question", date: D }]);
  prepareQuestion({ date: D, question: "問い", material: "work" });
  assert.deepEqual(pendingWork(morning), []);
  assert.deepEqual(pendingWork(evening), [{ kind: "question", date: "2026-10-17" }]);
  saveRecording(D, "answer", audio());
  submit(D);
  assert.deepEqual(pendingWork(morning), [{ kind: "why", date: D }]);
  askWhy(D, "なぜ?");
  assert.deepEqual(pendingWork(morning), []);
  saveRecording(D, "why", audio());
  submit(D);
  assert.deepEqual(pendingWork(morning), [{ kind: "feedback", date: D }]);
});
