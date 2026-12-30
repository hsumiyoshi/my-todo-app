/**
 * #1837: 声の会話の要約が届いた後、話しかけられるのを待たずに、秘書がタスクに照らして札とまとめを出す。
 * いつ動くか・何を渡すか(新しい分だけ)・うまくいかない時・人間が先に話しかけた時を確かめる。画面の側は scripts/e2e/ld1837.mjs
 */
import "./setup";
import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "drizzle-orm";
import { leadAt, leadNear, leadSoon } from "../lib/chat/leadSoon";
import { chatState } from "../lib/chat/state";
import { chatView, closeConversation, conversationForTurn, IDLE_HOURS, LEAD_KEEP_HOURS } from "../lib/chat/store";
import { LEAD_CALLS, liveTurn, MAX_CALLS, runChatTurn, runLeadTurn, setChatModelForTest, type ModelCall, type ModelReply } from "../lib/chat/turn";
import { lastTalkAt } from "../lib/clone/digest";
import { getDb } from "../lib/db";
import { busyUntil } from "../lib/favor/soon";
import { noteAppChange } from "../lib/live/changes";
import { leadDue, LEAD_OPEN_MS, LEAD_QUIET_MS, LEAD_RETRY_MS, LEAD_TRIES, waitingTalks } from "../lib/live/lead";
import { endTalk } from "../lib/live/talks";
import { createTask, getTask } from "../lib/tasks";

const APP = "ai:ClaudeTalk";
const NOW = new Date(2031, 1, 3, 22, 0, 0);
const later = (min: number) => new Date(NOW.getTime() + min * 60_000);

function reset() {
  const db = getDb();
  for (const t of ["live_acts", "live_talks", "ai_changes", "chat_usage", "chat_proposals", "chat_messages", "chat_conversations", "questions", "activity_log", "tasks"]) db.run(sql.raw(`DELETE FROM ${t}`));
  setChatModelForTest(null);
}
const tell = (about: string, at: Date, more: Partial<Parameters<typeof endTalk>[0]> = {}) => endTalk({ about, ...more }, APP, at);

/** Claude アプリの AI が、話の間にタスクの予定日を変えた */
const moved = (taskId: string, at: Date) => noteAppChange({ kind: "task_change", actor: APP, taskId, title: "柵の板を買う", before: { scheduledDate: null }, after: { scheduledDate: "2031-02-05" } }, at);

const reply = (content: unknown[], stop = "end_turn"): ModelReply => ({ content, stop_reason: stop, model: "claude-opus-5-6", usage: { input_tokens: 100, output_tokens: 50 } });
const text = (t: string) => ({ type: "text", text: t });
const card = (id: string, title: string) => ({ type: "tool_use", id, name: "propose_task", input: { title, description: `${title}。花壇の柵を木で作るため`, assignee: "human" } });
const look = (id: string, query: string) => ({ type: "tool_use", id, name: "search_tasks", input: { query } });

type Sent = { messages: { role: string; content: { type: string; text?: string }[] }[]; tool_choice?: { type: string } };
/** 決めた返事を順に返す偽のモデル。関数なら、返す前に動かす */
function script(replies: (ModelReply | Error | (() => ModelReply))[]): Sent[] {
  const sent: Sent[] = [];
  let i = 0;
  const call: ModelCall = async (params) => {
    sent.push(JSON.parse(JSON.stringify(params)) as Sent);
    const r = replies[Math.min(i++, replies.length - 1)];
    if (r instanceof Error) throw r;
    return typeof r === "function" ? r() : r;
  };
  setChatModelForTest(call);
  return sent;
}
/** 最後に送った、【アプリ】の文 */
const appText = (s: Sent) => s.messages.flatMap((m) => (m.role === "user" ? m.content : [])).filter((b) => b.text?.startsWith("【アプリ】")).at(-1)!.text!;
const items = () => chatView().conversation?.items ?? [];
const kinds = () => items().map((i) => i.kind);
function withEnv(name: string, value: string, f: () => void): void {
  const was = process.env[name];
  process.env[name] = value;
  try {
    f();
  } finally {
    if (was === undefined) delete process.env[name];
    else process.env[name] = was;
  }
}

// ---- いつ動くか ----

test("最後の要約から3分静かになったら動く。後から届けば延び、同じ文の送り直しでは延びない", () => {
  reset();
  assert.equal(leadDue(LEAD_QUIET_MS), null);
  tell("花壇の柵は木にする", NOW);
  assert.equal(leadDue(LEAD_QUIET_MS), NOW.getTime() + 3 * 60_000);
  assert.equal(leadDue(LEAD_OPEN_MS), NOW.getTime() + 30_000);
  tell("塗り直しは2年に1回", later(2));
  assert.equal(leadDue(LEAD_QUIET_MS), later(5).getTime());
  tell("塗り直しは2年に1回", later(4));
  assert.equal(leadDue(LEAD_QUIET_MS), later(5).getTime(), "中身が増えていない");
  tell("", later(6), { next: ["板を測る"] });
  assert.equal(leadDue(LEAD_QUIET_MS), later(9).getTime(), "決まった事や次の一歩だけでも、仕切る物が増えた");
});

test("要約の無い会話(声で変えただけ)と、この仕組みの前に届いた要約では動かない", () => {
  reset();
  const t = createTask({ title: "柵の板を買う" }, "human");
  moved(t.id, NOW);
  assert.deepEqual(waitingTalks(), []);
  tell("前の版で届いた話", NOW);
  getDb().run(sql`UPDATE live_talks SET told_at = NULL`);
  assert.deepEqual([waitingTalks().length, leadDue(LEAD_QUIET_MS)], [0, null]);
});

test("鍵が無い時と、月の上限に近い時は、自分からは動かない。サーバーを起こしておくのも、もうすぐ動く時だけ", async () => {
  reset();
  tell("花壇の柵は木にする", NOW);
  assert.deepEqual([leadAt(NOW), leadNear(NOW), await runLeadTurn(later(3))], [null, false, "none"]);
  withEnv("ANTHROPIC_API_KEY", "test-key", () => {
    assert.equal(leadAt(NOW), later(3).getTime());
    assert.deepEqual([leadNear(NOW), busyUntil(NOW.getTime()), chatState(NOW).leading], [true, true, true]);
    leadSoon(NOW);
    withEnv("CHAT_MONTHLY_CAP_USD", "1", () => assert.deepEqual([leadAt(NOW), leadNear(NOW)], [null, false]));
  });
  assert.equal(chatState(NOW).leading, false);
});

// ---- 仕切る ----

test("要約を渡すと、札とまとめが窓に並ぶ。人間の発言は増えず、費用は仕切る番として残る", async () => {
  reset();
  script([reply([text("まとめ")])]);
  await runChatTurn("おはよう", () => {}, later(-600));
  assert.equal(await runLeadTurn(NOW), "none");
  assert.equal(getDb().get<{ n: number }>(sql`SELECT count(*) AS n FROM chat_conversations`)!.n, 1, "仕切る物が無ければ、前の話を閉じず、新しい話も作らない");
  reset();
  tell("花壇の柵は木にする", NOW, { decided: ["柵は木"], next: ["板の長さを測る"] });
  const sent = script([reply([look("u1", "板")], "tool_use"), reply([card("u2", "花壇の板の長さを測る")], "tool_use"), reply([text("花壇の話でした。\n\n**押してほしい物**\n- 板の長さを測る")])]);
  assert.equal(await runLeadTurn(later(3)), "done");
  assert.deepEqual(kinds(), ["talk", "proposal", "ai"]);
  assert.equal(lastTalkAt(), null, "人間が話した時刻は動かない");
  const app = appText(sent[0]);
  assert.match(app, /声の会話の要約が届いています。人間は、まだ窓で何も言っていません/);
  assert.match(app, /新しく届いた話した事の要約:\n- 花壇の柵は木にする\n新しく届いた決まった事:\n- 柵は木\n新しく届いた次の一歩:\n- 板の長さを測る/);
  assert.doesNotMatch(app, /前に仕切った分|もう変えた物|思いつき/);
  assert.deepEqual(getDb().all(sql`SELECT source, count(*) AS n FROM chat_usage GROUP BY source`), [{ source: "lead", n: 3 }]);
  assert.deepEqual([waitingTalks().length, liveTurn(), await runLeadTurn(later(4))], [0, null, "none"]);
  assert.equal(sent.length, 3, "仕切る物が無ければ、送らない");
});

test("次の要約では、新しい分だけを渡す。同じ話の中なら、前の分は繰り返さない", async () => {
  reset();
  const t = createTask({ title: "柵の板を買う" }, "human");
  tell("花壇の柵は木にする", NOW, { decided: ["柵は木"] });
  script([reply([text("まとめ1")])]);
  await runLeadTurn(later(3));
  moved(t.id, later(9));
  tell("水やりは朝だけにする", later(10), { decided: ["柵は木", "水やりは朝"] });
  const sent = script([reply([text("まとめ2")])]);
  assert.equal(await runLeadTurn(later(13)), "done");
  const app = appText(sent[0]);
  assert.match(app, /- 水やりは朝だけにする\n新しく届いた決まった事:\n- 水やりは朝\n前に届いた分は、もうこの話の中で仕切ってあります。\n会話の間に、もう変えた物: 「柵の板を買う」の予定日を なし → 2\/5 にした$/);
  assert.doesNotMatch(app, /柵は木/);
  assert.deepEqual(items().flatMap((i) => (i.kind === "ai" ? [i.text] : [])), ["まとめ1", "まとめ2"]);

  // 話が替わったら、前の分も短く添える
  closeConversation(later(20));
  tell("ホースを買い替える", later(21));
  const third = script([reply([text("まとめ3")])]);
  await runLeadTurn(later(24));
  assert.match(appText(third[0]), /- ホースを買い替える\n前に仕切った分\(もう扱った。思い出すためだけに読む\): 花壇の柵は木にする \/ 水やりは朝だけにする \/ 柵は木 \/ 水やりは朝/);
});

test("仕切っている間に届いた分は、次に回る", async () => {
  reset();
  tell("花壇の柵は木にする", NOW);
  script([() => (tell("水やりは朝だけにする", later(4)), reply([text("まとめ1")]))]);
  assert.equal(await runLeadTurn(later(3)), "done");
  assert.equal(leadDue(LEAD_QUIET_MS), later(7).getTime());
  const sent = script([reply([text("まとめ2")])]);
  await runLeadTurn(later(7));
  assert.match(appText(sent[0]), /- 水やりは朝だけにする/);
  assert.doesNotMatch(appText(sent[0]), /- 花壇の柵/);
});

test("調べる回数は12回まで。最後の1回は道具を使わせず、まとめを書かせる", async () => {
  reset();
  tell("花壇の柵は木にする", NOW);
  const looks = Array.from({ length: LEAD_CALLS - 1 }, (_, i) => reply([look(`u${i}`, `板${i}`)], "tool_use"));
  const sent = script([...looks, reply([text("まとめ")])]);
  assert.equal(await runLeadTurn(later(3)), "done");
  assert.equal(sent.length, LEAD_CALLS);
  assert.deepEqual(sent.map((s) => s.tool_choice?.type ?? "-"), [...looks.map(() => "-"), "none"]);
});

// ---- 人間が先に話しかけた時 ----

test("人間が先に話しかけたら、その返事の中で一緒に仕切る。後で自分からは繰り返さない", async () => {
  reset();
  tell("花壇の柵は木にする", NOW);
  const sent = script([reply([text("はい。柵の札も出しました")])]);
  await runChatTurn("明日の予定は?", () => {}, later(1));
  const app = appText(sent[0]);
  assert.match(app, /人間の発言に先に答え、その後で、次の新しい分を「声の会話を仕切る」のとおりに仕切ってください。\n.*\n新しく届いた話した事の要約:\n- 花壇の柵は木にする/);
  assert.equal(app.split("花壇の柵は木にする").length, 2, "窓の外でした事としては、重ねて渡さない");
  assert.deepEqual([waitingTalks().length, await runLeadTurn(later(5))], [0, "none"]);
  // 仕切った後の話しかけには、もう渡さない
  await runChatTurn("ありがとう", () => {}, later(6));
  assert.equal(appText(sent.at(-1)!).includes("花壇"), false);
  assert.deepEqual(getDb().all(sql`SELECT DISTINCT source FROM chat_usage`), [{ source: "chat" }]);
});

test("要約のある話しかけだけ、調べる回数を増やす", async () => {
  reset();
  const many = () => Array.from({ length: 20 }, (_, i) => reply([look(`u${i}`, `板${i}`)], "tool_use"));
  const plain = script(many());
  await runChatTurn("板の事を調べて", () => {}, NOW);
  assert.deepEqual([plain.length, plain.some((s) => s.tool_choice)], [MAX_CALLS, false]);
  tell("花壇の柵は木にする", later(1));
  const led = script(many());
  await runChatTurn("板の事を調べて", () => {}, later(2));
  assert.deepEqual([led.length, led.at(-1)!.tool_choice?.type], [LEAD_CALLS, "none"]);
});

test("人間への返事が途中で止まったら、要約はまだのまま残る", async () => {
  reset();
  tell("花壇の柵は木にする", NOW);
  script([new Error("届かない")]);
  await runChatTurn("明日の予定は?", () => {}, later(1));
  assert.equal(waitingTalks().length, 1);
  script([reply([card("u1", "板の長さを測る")], "max_tokens")]);
  await runChatTurn("明日の予定は?", () => {}, later(2));
  assert.deepEqual([waitingTalks().length, kinds().includes("proposal")], [1, false], "長すぎて切れた時も、次に回る");
});

test("人間への返事が断られたら、要約はもう渡さない。次の発言まで断られ続けない", async () => {
  reset();
  tell("花壇の柵は木にする", NOW);
  script([reply([], "refusal")]);
  await runChatTurn("明日の予定は?", () => {}, later(1));
  assert.equal(waitingTalks().length, 0);
  closeConversation(later(2));
  const sent = script([reply([text("はい")])]);
  await runChatTurn("明日の予定は?", () => {}, later(3));
  assert.equal(JSON.stringify(sent[0].messages).includes("花壇"), false);
});

test("秘書が仕切った後に人間が話しかけても、同じ話の中では要約を繰り返さない。話が替わった時と、その後に変えた物は伝える", async () => {
  const t = () => createTask({ title: "柵の板を買う" }, "human");
  const talked = async (between: () => void) => {
    reset();
    script([reply([text("はい")])]);
    await runChatTurn("おはよう", () => {}, later(-30));
    tell("花壇の柵は木にする", NOW);
    await runLeadTurn(later(3));
    between();
    const sent = script([reply([text("はい")])]);
    await runChatTurn("1つ目はやめておく", () => {}, later(10));
    return appText(sent[0]);
  };
  assert.doesNotMatch(await talked(() => {}), /花壇の柵/);
  assert.match(await talked(() => closeConversation(later(5))), /花壇の柵は木にする/);
  assert.match(await talked(() => moved(t().id, later(5))), /「柵の板を買う」の予定日を なし → 2\/5 にした/);
});

test("秘書がほかの返事を書いている間は、待つ", async () => {
  reset();
  tell("花壇の柵は木にする", NOW);
  let inner = "";
  script([reply([text("はい")])]);
  const wait: ModelCall = async () => {
    inner = await runLeadTurn(later(3));
    return reply([text("はい")]);
  };
  setChatModelForTest(wait);
  await runChatTurn("明日の予定は?", () => {}, later(1));
  assert.equal(inner, "busy");
});

// ---- うまくいかない時 ----

test("返事が届かなければ、何も残さず、間を空けて試す。5回でやめ、新しい要約が届けばまた試す", async () => {
  reset();
  tell("花壇の柵は木にする", NOW);
  script([new Error("届かない")]);
  let at = later(3);
  for (let n = 1; n < LEAD_TRIES; n++) {
    assert.equal(await runLeadTurn(at), "failed");
    const next = leadDue(LEAD_QUIET_MS)!;
    assert.ok(Math.abs(next - at.getTime() - n * LEAD_RETRY_MS) < 2_000, `${n}回目の後`);
    at = new Date(next);
  }
  assert.equal(await runLeadTurn(at), "failed");
  assert.deepEqual([leadDue(LEAD_QUIET_MS), waitingTalks().length], [null, 1], "自分からはやめるが、人間が話しかけた時に渡せる");
  assert.equal(getDb().get<{ n: number }>(sql`SELECT count(*) AS n FROM chat_messages`)!.n, 0);
  assert.deepEqual(kinds(), ["talk"]);
  tell("水やりは朝だけにする", later(300));
  assert.equal(leadDue(LEAD_QUIET_MS), later(303).getTime());
});

test("Claude が断った要約は、同じ形で送り直さない", async () => {
  reset();
  tell("花壇の柵は木にする", NOW);
  script([reply([], "refusal")]);
  assert.equal(await runLeadTurn(later(3)), "failed");
  assert.deepEqual([leadDue(LEAD_QUIET_MS), kinds()], [null, ["talk"]]);
  tell("水やりは朝だけにする", later(10));
  assert.equal(leadDue(LEAD_QUIET_MS), later(13).getTime(), "同じ会話でも、新しい要約が届けば数え直す");
});

test("最初の返事が届かなかった番で伝えた「札をどうしたか」は、次の番でもう一度伝える", async () => {
  reset();
  tell("花壇の柵は木にする", NOW);
  script([reply([card("u1", "板の長さを測る")], "tool_use"), reply([text("まとめ")])]);
  await runLeadTurn(later(3));
  getDb().run(sql`UPDATE chat_proposals SET dismissed_at = ${later(4).toISOString()}`);
  tell("水やりは朝だけにする", later(10));
  script([new Error("届かない")]);
  await runLeadTurn(later(13));
  const sent = script([reply([text("まとめ2")])]);
  await runLeadTurn(later(30));
  assert.match(appText(sent[0]), /札「板の長さを測る」は、人間が外しました/);
});

// ---- 窓 ----

test("人間がまだ答えていないまとめの話は、24時間は続ける。答えた後は、今までどおり6時間", async () => {
  reset();
  tell("花壇の柵は木にする", NOW);
  script([reply([card("u1", "板の長さを測る")], "tool_use"), reply([text("まとめ")])]);
  await runLeadTurn(later(3));
  const id = chatView().conversation!.id;
  const morning = later(3 + IDLE_HOURS * 60 + 60);
  await runChatTurn("1つ目はやめておく", () => {}, morning);
  assert.equal(chatView().conversation!.id, id, "夜のまとめに、朝そのまま答えられる");
  assert.equal(conversationForTurn(new Date(morning.getTime() + (IDLE_HOURS + 1) * 3_600_000)).rolled, "idle");
});

test("話が替わっても、秘書が自分から出した札は残る。押した物と外した物は移さない", async () => {
  reset();
  tell("花壇の柵は木にする", NOW);
  script([reply([card("u1", "板の長さを測る"), card("u2", "柵の色を選ぶ")], "tool_use"), reply([text("まとめ")])]);
  await runLeadTurn(later(3));
  getDb().run(sql`UPDATE chat_proposals SET dismissed_at = ${later(4).toISOString()} WHERE title = '柵の色を選ぶ'`);
  const { rolled } = conversationForTurn(later(4 + LEAD_KEEP_HOURS * 60));
  assert.equal(rolled, "idle");
  assert.deepEqual(items().map((i) => (i.kind === "proposal" ? i.title : i.kind)), ["talk", "板の長さを測る"]);
});

test("秘書が自分から始めた話でも、人間が前に見ていた話を画面に残す。人間が書いたら消える", async () => {
  reset();
  script([reply([text("前の返事")])]);
  await runChatTurn("前の質問", () => {}, NOW);
  tell("花壇の柵は木にする", later(600));
  await runLeadTurn(later(603));
  const v = chatView();
  assert.deepEqual(v.previous?.items.map((i) => i.kind), ["human", "ai"]);
  assert.deepEqual(v.conversation?.items.map((i) => i.kind), ["talk", "ai"]);
  await runChatTurn("続き", () => {}, later(610));
  assert.equal(chatView().previous, null);
});

test("仕切る番の札も、押すまでタスクは変わらない", async () => {
  reset();
  const t = createTask({ title: "柵の板を買う" }, "human");
  tell("板は来週買う", NOW);
  script([reply([{ type: "tool_use", id: "u1", name: "propose_change", input: { seq: t.seq, scheduled_date: "2031-02-10" } }], "tool_use"), reply([text("まとめ")])]);
  await runLeadTurn(later(3));
  assert.deepEqual(kinds(), ["talk", "change", "ai"]);
  assert.equal(getTask(t.id)!.scheduledDate, null);
});
