/**
 * #1225: 受付のチャットの「頼み」。人間は「夜の部」のような長い頼みを、毎回同じ言葉で書いていた。
 * 名前と手順で残し、短い言葉で呼ぶ。人間は呼び方を「両方」と決めた。
 * (A) 名前そのもの・ボタン: 【アプリ】の文で手順を渡す。(B) 言い換え: 受付が get_skill で読む。
 * 登録は人間だけ(「頼み」の欄か、受付の頼みの札を押した時)。
 * Claude API は偽のモデル(setChatModelForTest)で受ける。本物には送らない
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import {
  addSkill,
  calledSkill,
  deleteSkill,
  findSkill,
  listSkills,
  normalizeSkillName,
  saveSkillByName,
  SKILL_MAX,
  SKILL_NAME_MAX,
  SKILL_STEPS_MAX,
  skillForTool,
  skillLines,
  updateSkill,
} from "../lib/chat/skills";
import { applyChange, chatView, dismissProposal, saveSkillFromProposal, taskFromProposal, type ChatItem } from "../lib/chat/store";
import { chatState } from "../lib/chat/state";
import { CHAT_TOOLS, runChatTool, type ToolOutcome } from "../lib/chat/tools";
import { CHAT_SYSTEM } from "../lib/chat/prompt";
import { nowLabel, runChatTurn, setChatModelForTest, type ChatEvent, type ModelCall, type ModelReply } from "../lib/chat/turn";
import { GET as skillsGet, POST as skillsPost } from "../app/api/chat/skills/route";
import { DELETE as skillDelete, PATCH as skillPatch } from "../app/api/chat/skills/[id]/route";
import { POST as proposalPost } from "../app/api/chat/proposals/[id]/route";

const USAGE = { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0 };
const reply = (content: unknown[], stop: string = "end_turn"): ModelReply => ({ content, stop_reason: stop, model: "claude-opus-5-6", usage: USAGE });
const text = (t: string) => ({ type: "text", text: t, citations: null });
const use = (id: string, name: string, input: unknown) => ({ type: "tool_use", id, name, input });

/** 決めた返事を順に返す偽のモデル。送られた形を残す */
function script(replies: ModelReply[]): { call: ModelCall; sent: { messages: { role: string; content: { type: string; text?: string; content?: string }[] }[] }[] } {
  const sent: { messages: { role: string; content: { type: string; text?: string; content?: string }[] }[] }[] = [];
  let i = 0;
  const call: ModelCall = async (params, on) => {
    sent.push(JSON.parse(JSON.stringify(params)));
    const r = replies[Math.min(i++, replies.length - 1)];
    for (const b of r.content) if ((b as { type: string }).type === "text") on.text((b as { text: string }).text);
    for (const b of r.content) if ((b as { type: string }).type === "tool_use") on.tool((b as { name: string }).name);
    return r;
  };
  return { call, sent };
}

async function turn(t: string, now?: Date): Promise<ChatEvent[]> {
  const events: ChatEvent[] = [];
  await runChatTurn(t, (e) => events.push(e), now);
  return events;
}

/** 最後に送った人間の発言の【アプリ】の文 */
const appLine = (sent: ReturnType<typeof script>["sent"]) => {
  const last = sent.at(-1)!.messages.filter((m) => m.role === "user" && m.content[0]?.type === "text").at(-1)!;
  return last.content[0].text ?? "";
};

function reset() {
  const db = getDb();
  for (const t of ["chat_messages", "chat_proposals", "chat_conversations", "chat_usage", "chat_skills"]) db.run(sql.raw(`DELETE FROM ${t}`));
  setChatModelForTest(null);
}

const NIGHT = "今日と明日の予定と期限を読む。期限が近い物か短い物を3〜4個選ぶ。重い物は後の日へ動かす案を出す。重なっていそうなタスクも伝える";
const MORNING = "今日の予定を読み、最初の1つを決める";

const skillCards = () => (chatView().conversation?.items ?? []).filter((i): i is Extract<ChatItem, { kind: "skill" }> => i.kind === "skill");
const cardIds = () => getDb().all<{ id: number }>(sql`SELECT id FROM chat_proposals WHERE kind = 'skill' ORDER BY id`).map((r) => r.id);

// ---- 名前と手順の確かめ ----

test("名前: NFKC にそろえ、前後の空白を除き、中の空白は1つにまとめる。20字まで", () => {
  reset();
  assert.equal(normalizeSkillName("  ＡＢＣ　の部\n"), "ABC の部");
  assert.equal(normalizeSkillName("朝 \t　の部"), "朝 の部");
  assert.equal(normalizeSkillName(12), "");
  const s = addSkill({ name: "  夜の部 ", steps: `  ${NIGHT}\n` });
  assert.equal(s.name, "夜の部");
  assert.equal(s.steps, NIGHT, "手順も前後の空白を除く");
  assert.throws(() => addSkill({ name: "   ", steps: "x" }), /頼みの名前を書いてください/);
  assert.throws(() => addSkill({ steps: "x" }), /頼みの名前を書いてください/);
  assert.throws(() => addSkill({ name: "あ".repeat(SKILL_NAME_MAX + 1), steps: "x" }), /20字までです\(今 21字\)/);
  assert.equal(addSkill({ name: "い".repeat(SKILL_NAME_MAX), steps: "x" }).name.length, 20, "ちょうど20字は通る");
  // 絵文字も1字に数える(画面の数え方と同じ)
  assert.equal(Array.from(addSkill({ name: "🌙".repeat(SKILL_NAME_MAX), steps: "x" }).name).length, 20);
});

test("手順: 空は断る。1000字まで", () => {
  reset();
  assert.throws(() => addSkill({ name: "朝の部", steps: " \n " }), /頼みの手順を書いてください/);
  assert.throws(() => addSkill({ name: "朝の部", steps: 5 }), /頼みの手順を書いてください/);
  assert.throws(() => addSkill({ name: "朝の部", steps: "あ".repeat(SKILL_STEPS_MAX + 1) }), /1000字までです\(今 1001字\)/);
  assert.equal(addSkill({ name: "朝の部", steps: "あ".repeat(SKILL_STEPS_MAX) }).steps.length, 1000);
});

test("同じ名前は重ねない(全角と半角・大文字と小文字の違いも同じ名前)", () => {
  reset();
  addSkill({ name: "Night", steps: NIGHT });
  assert.throws(() => addSkill({ name: "ｎｉｇｈｔ", steps: "x" }), /「night」という頼みは、もうあります/);
  assert.throws(() => addSkill({ name: " NIGHT ", steps: "x" }), /もうあります/);
  assert.equal(listSkills().length, 1);
  assert.equal(findSkill("ＮＩＧＨＴ")?.name, "Night");
  assert.equal(findSkill(""), null);
});

test(`上限: ${SKILL_MAX}個まで。消すと、また足せる`, () => {
  reset();
  for (let i = 1; i <= SKILL_MAX; i++) addSkill({ name: `頼み${i}`, steps: `手順${i}` });
  assert.throws(() => addSkill({ name: "21個目", steps: "x" }), /20個まで登録できます/);
  assert.equal(listSkills().length, SKILL_MAX);
  deleteSkill(listSkills()[0].id);
  assert.equal(addSkill({ name: "21個目", steps: "x" }).name, "21個目");
  assert.deepEqual(
    listSkills()
      .slice(-2)
      .map((s) => s.name),
    ["頼み20", "21個目"],
    "登録した順に並ぶ"
  );
});

test("直す: 送った欄だけ変える。ほかの頼みと同じ名前にはできない。自分の名前の大文字小文字は変えられる", () => {
  reset();
  const a = addSkill({ name: "night", steps: NIGHT }, new Date("2031-01-01T00:00:00Z"));
  const b = addSkill({ name: "朝の部", steps: MORNING });
  const steps = updateSkill(a.id, { steps: "手順を直した" }, new Date("2031-01-02T00:00:00Z"));
  assert.equal(steps.name, "night");
  assert.equal(steps.steps, "手順を直した");
  assert.equal(steps.updatedAt, "2031-01-02T00:00:00.000Z");
  assert.equal(steps.createdAt, "2031-01-01T00:00:00.000Z");
  assert.equal(updateSkill(a.id, { name: "Night" }).name, "Night", "自分と同じ名前(大文字小文字だけ違う)は通る");
  assert.throws(() => updateSkill(b.id, { name: "ＮＩＧＨＴ" }), /「NIGHT」という頼みは、もうあります/);
  assert.throws(() => updateSkill(b.id, { name: "あ".repeat(21) }), /20字まで/);
  assert.throws(() => updateSkill(b.id, { steps: "" }), /手順を書いて/);
  assert.throws(() => updateSkill(9999, { steps: "x" }), /頼みが見つかりません/);
  assert.equal(findSkill("朝の部")?.steps, MORNING, "断った時は変えない");
  deleteSkill(b.id);
  assert.throws(() => deleteSkill(b.id), /頼みが見つかりません/);
  assert.deepEqual(
    listSkills().map((s) => s.name),
    ["Night"]
  );
});

test("名前で残す(札を押した時): 同じ名前があれば手順を直し、無ければ足す", () => {
  reset();
  const a = saveSkillByName("夜の部", NIGHT);
  const b = saveSkillByName("夜の部", "新しい手順");
  assert.equal(a.id, b.id);
  assert.equal(b.steps, "新しい手順");
  assert.equal(listSkills().length, 1);
});

// ---- 人間の口 ----

const req = (path: string, method: string, body?: unknown, headers: Record<string, string> = {}) =>
  new NextRequest(`http://localhost${path}`, { method, headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const idParams = (id: number | string) => ({ params: Promise.resolve({ id: String(id) }) });

test("口: 人間は読む・足す・直す・消すができる。誤りは 400、無い頼みは 404", async () => {
  reset();
  const made = await skillsPost(req("/api/chat/skills", "POST", { name: "夜の部", steps: NIGHT }));
  assert.equal(made.status, 201);
  const { skill } = (await made.json()) as { skill: { id: number; name: string } };
  assert.equal(skill.name, "夜の部");
  const list = (await (await skillsGet(req("/api/chat/skills", "GET"))).json()) as { skills: { name: string }[]; limits: unknown };
  assert.deepEqual(
    list.skills.map((s) => s.name),
    ["夜の部"]
  );
  assert.deepEqual(list.limits, { name: 20, steps: 1000, max: 20 });
  const dup = await skillsPost(req("/api/chat/skills", "POST", { name: "夜の部", steps: "x" }));
  assert.equal(dup.status, 400);
  assert.match(((await dup.json()) as { error: string }).error, /もうあります/);
  assert.equal((await skillsPost(new NextRequest("http://localhost/api/chat/skills", { method: "POST", body: "{" }))).status, 400);
  const patched = await skillPatch(req(`/api/chat/skills/${skill.id}`, "PATCH", { steps: "直した手順" }), idParams(skill.id));
  assert.equal(patched.status, 200);
  assert.equal(findSkill("夜の部")?.steps, "直した手順");
  assert.equal((await skillPatch(req(`/api/chat/skills/${skill.id}`, "PATCH", { name: "" }), idParams(skill.id))).status, 400);
  assert.equal((await skillPatch(req("/api/chat/skills/9999", "PATCH", { steps: "x" }), idParams(9999))).status, 404);
  assert.equal((await skillPatch(req("/api/chat/skills/x", "PATCH", { steps: "x" }), idParams("x"))).status, 400);
  assert.equal((await skillDelete(req(`/api/chat/skills/${skill.id}`, "DELETE"), idParams(skill.id))).status, 200);
  assert.equal(listSkills().length, 0);
  assert.equal((await skillDelete(req(`/api/chat/skills/${skill.id}`, "DELETE"), idParams(skill.id))).status, 404);
});

test("口: AI の鍵は断る(403)。ログインしていなければ 401。頼みは人間と受付の間の物", async () => {
  reset();
  const s = addSkill({ name: "夜の部", steps: NIGHT });
  process.env.API_TOKEN = "sk-1225";
  const ai = { authorization: "Bearer sk-1225", "x-actor-id": "claude-code:sk1225" };
  try {
    assert.equal((await skillsGet(req("/api/chat/skills", "GET", undefined, ai))).status, 403);
    assert.equal((await skillsPost(req("/api/chat/skills", "POST", { name: "朝の部", steps: MORNING }, ai))).status, 403);
    assert.equal((await skillPatch(req(`/api/chat/skills/${s.id}`, "PATCH", { steps: "x" }, ai), idParams(s.id))).status, 403);
    assert.equal((await skillDelete(req(`/api/chat/skills/${s.id}`, "DELETE", undefined, ai), idParams(s.id))).status, 403);
  } finally {
    delete process.env.API_TOKEN;
  }
  process.env.APP_PASSWORD = "pw-1225";
  try {
    assert.equal((await skillsGet(req("/api/chat/skills", "GET"))).status, 401);
    assert.equal((await skillsPost(req("/api/chat/skills", "POST", { name: "朝の部", steps: MORNING }))).status, 401);
    assert.equal((await skillPatch(req(`/api/chat/skills/${s.id}`, "PATCH", { steps: "x" }), idParams(s.id))).status, 401);
    assert.equal((await skillDelete(req(`/api/chat/skills/${s.id}`, "DELETE"), idParams(s.id))).status, 401);
  } finally {
    delete process.env.APP_PASSWORD;
  }
  assert.deepEqual(
    listSkills().map((x) => [x.name, x.steps]),
    [["夜の部", NIGHT]],
    "断った呼び出しでは変わらない"
  );
  // 画面の状態にも載る(書く欄の上のボタン)
  assert.deepEqual(chatState().skills, [{ id: s.id, name: "夜の部", steps: NIGHT }]);
  assert.deepEqual(chatState().skillLimits, { name: 20, steps: 1000, max: 20 });
});

// ---- (A) 名前で呼ぶ ----

test("名前で呼ぶ: 名前だけ・名前の後に空白か句読点。文の途中や、名前で始まる別の言葉は呼ばない", () => {
  reset();
  // 短い名前を先に登録しても、長い名前を先に見る(「night shift」を「night」と読まない)
  addSkill({ name: "Night", steps: "短い方" });
  const night = addSkill({ name: "夜の部", steps: NIGHT });
  const yoru = addSkill({ name: "夜", steps: "夜だけ" });
  const abc = addSkill({ name: "Night Shift", steps: "x" });
  const call = (t: string) => {
    const hit = calledSkill(t);
    return hit ? [hit.skill.name, hit.rest] : null;
  };
  assert.deepEqual(call("夜の部"), ["夜の部", ""]);
  assert.deepEqual(call("  夜の部。 "), ["夜の部", ""], "句読点で終わっても呼ぶ");
  assert.deepEqual(call("夜の部 明日は休み"), ["夜の部", "明日は休み"], "名前の後ろは、足した指示");
  assert.deepEqual(call("夜の部、明日は休み"), ["夜の部", "明日は休み"]);
  assert.deepEqual(call("夜の部\n明日は休み"), ["夜の部", "明日は休み"]);
  assert.deepEqual(call("夜の部　明日は休み"), ["夜の部", "明日は休み"], "全角の空白も区切り");
  assert.equal(call("夜の部屋を片付けたい"), null, "名前で始まる別の言葉は呼ばない");
  assert.equal(call("今日も夜の部をお願い"), null, "文の途中の名前は呼ばない");
  assert.equal(call(""), null);
  assert.deepEqual(call("夜 早めに"), ["夜", "早めに"], "短い名前も呼べる");
  assert.deepEqual(call("ｎｉｇｈｔ　ｓｈｉｆｔ!"), ["Night Shift", ""], "NFKC・大文字小文字の違いは見ない");
  assert.deepEqual(call("night  shift please"), ["Night Shift", "please"], "中の空白の数は見ない");
  assert.deepEqual(call("night, please"), ["Night", "please"]);
  assert.equal(night.id > 0 && yoru.id > 0 && abc.id > 0, true);
  assert.equal(calledSkill("夜の部", []), null, "頼みが無ければ呼ばない");
});

test("【アプリ】の文: 頼みの名前を毎回並べる。手順を渡すのは、名前で呼んだ頼みだけ", () => {
  reset();
  assert.deepEqual(skillLines("夜の部"), [], "頼みが無ければ書かない");
  addSkill({ name: "夜の部", steps: NIGHT });
  addSkill({ name: "朝の部", steps: MORNING });
  assert.deepEqual(skillLines("こんにちは"), ["登録した頼み: 夜の部・朝の部"]);
  const called = skillLines("朝の部");
  assert.equal(called.length, 2);
  assert.equal(called[1], `この発言は、登録した頼み『朝の部』です。次の手順で動いてください:\n${MORNING}`);
  assert.ok(!called.join("\n").includes(NIGHT), "呼んでいない頼みの手順は渡さない");
  const extra = skillLines("朝の部 今日は軽めで");
  assert.equal(extra.length, 3);
  assert.equal(extra[2], "名前の後ろの言葉は、人間が足した指示です。手順と合わせて従ってください。");
});

test("話しかけ: 名前で呼ぶと、その発言の【アプリ】の文に手順が入る。前の発言は書き換えない", async () => {
  reset();
  const s = script([reply([text("はい。")])]);
  setChatModelForTest(s.call);
  const now = new Date("2031-03-03T12:00:00Z");
  await turn("こんにちは", now);
  assert.equal(appLine(s.sent), `【アプリ】今は ${nowLabel(now)} です。`, "頼みが無い時は、これまでと同じ1行");
  addSkill({ name: "夜の部", steps: NIGHT });
  addSkill({ name: "朝の部", steps: MORNING });
  await turn("夜の部", now);
  const second = s.sent.at(-1)!;
  const line = appLine(s.sent);
  assert.ok(line.startsWith(`【アプリ】今は ${nowLabel(now)} です。\n登録した頼み: 夜の部・朝の部\n`), line);
  assert.ok(line.includes(`この発言は、登録した頼み『夜の部』です。次の手順で動いてください:\n${NIGHT}`), line);
  assert.ok(!line.includes(MORNING), "呼んでいない頼みの手順は送らない");
  const human = second.messages.at(-1)!;
  assert.equal(human.content.at(-1)!.text, "夜の部", "人間の文はそのまま");
  assert.equal(second.messages[0].content[0].text, `【アプリ】今は ${nowLabel(now)} です。`, "前の発言は書き換えない");
  await turn("夜の部屋の電気を替えたい", now);
  const third = appLine(s.sent);
  assert.ok(third.includes("登録した頼み: 夜の部・朝の部"), "名前は毎回並べる");
  assert.ok(!third.includes("この発言は、登録した頼み"), "名前で始まる別の言葉では手順を渡さない");
  assert.ok(!third.includes(NIGHT));
  // 画面に出す自分の発言は、人間が書いた文だけ
  const humans = (chatView().conversation?.items ?? []).filter((i) => i.kind === "human").map((i) => (i as { text: string }).text);
  assert.deepEqual(humans, ["こんにちは", "夜の部", "夜の部屋の電気を替えたい"]);
});

// ---- (B) 言い換え: get_skill ----

test("get_skill: 名前で手順を返す。NFKC・大文字小文字・『』で囲んでも読む。無ければ、登録した名前を添えて返す", async () => {
  reset();
  const none = await runChatTool("get_skill", { name: "夜の部" });
  assert.equal(none.isError, false);
  assert.equal(none.content, "『夜の部』という頼みは見つかりませんでした。登録した頼みは、まだありません。");
  addSkill({ name: "夜の部", steps: NIGHT });
  addSkill({ name: "Night", steps: "英語の手順" });
  const hit = await runChatTool("get_skill", { name: "夜の部" });
  assert.equal(hit.isError, false);
  assert.equal(hit.content, `頼み『夜の部』の手順:\n${NIGHT}`);
  assert.equal((await runChatTool("get_skill", { name: "『夜の部』" })).content, `頼み『夜の部』の手順:\n${NIGHT}`);
  assert.equal((await runChatTool("get_skill", { name: "ＮＩＧＨＴ" })).content, "頼み『Night』の手順:\n英語の手順");
  const miss = await runChatTool("get_skill", { name: "朝の部" });
  assert.equal(miss.content, "『朝の部』という頼みは見つかりませんでした。登録した頼み: 夜の部・Night");
  assert.equal((await runChatTool("get_skill", { name: 3 })).isError, true, "形の違う入力は断る");
  assert.equal(skillForTool(undefined).startsWith("『』という頼みは見つかりませんでした"), true);
});

test("get_skill を話しかけの中で使う: 道具の結果に手順が入る", async () => {
  reset();
  addSkill({ name: "夜の部", steps: NIGHT });
  const s = script([reply([use("tu_g", "get_skill", { name: "夜の部" })], "tool_use"), reply([text("登録した『夜の部』で動きます。")])]);
  setChatModelForTest(s.call);
  await turn("今夜の整理をお願い");
  const result = s.sent[1].messages.at(-1)!.content[0];
  assert.equal(result.type, "tool_result");
  assert.equal(result.content, `頼み『夜の部』の手順:\n${NIGHT}`);
});

// ---- 頼みの札: propose_skill ----

test("頼みの札(新しい名前): 札を出すだけで、押すまで登録しない。押すと登録し、受付に伝える", async () => {
  reset();
  const s = script([
    reply([text("札を出します。"), use("tu_s", "propose_skill", { name: "夜の部", steps: NIGHT })], "tool_use"),
    reply([text("札を出しました。押すと登録します。")]),
    reply([text("はい。")]),
  ]);
  setChatModelForTest(s.call);
  const events = await turn("これ、夜の部として覚えて");
  assert.ok(events.some((e) => e.type === "proposal"));
  const result = s.sent[1].messages.at(-1)!.content[0];
  assert.equal(result.content, "頼み『夜の部』の札を出しました。人間が押すと登録します。まだ登録していません。");
  assert.equal(listSkills().length, 0, "受付は登録しない");
  const [card] = skillCards();
  assert.deepEqual(
    { name: card.name, steps: card.steps, oldSteps: card.oldSteps, applied: card.applied, dismissed: card.dismissed },
    { name: "夜の部", steps: NIGHT, oldSteps: null, applied: false, dismissed: false }
  );
  assert.throws(() => taskFromProposal(card.id), /頼みの札です/, "タスクにはしない");
  assert.throws(() => applyChange(card.id), /直す札が見つかりません/);
  // タスクの札は、頼みとして登録しない
  const taskCard = getDb().get<{ id: number }>(
    sql`INSERT INTO chat_proposals (conversation_id, message_id, title, description, assignee, created_at) VALUES (${chatView().conversation!.id}, 1, ${"夜の部"}, ${"説明"}, ${"human"}, ${new Date().toISOString()}) RETURNING id`
  )!;
  assert.throws(() => saveSkillFromProposal(taskCard.id), /頼みの札が見つかりません/);
  getDb().run(sql`DELETE FROM chat_proposals WHERE id = ${taskCard.id}`);
  const saved = saveSkillFromProposal(card.id);
  assert.equal(saved.name, "夜の部");
  assert.equal(findSkill("夜の部")?.steps, NIGHT);
  assert.equal(saveSkillFromProposal(card.id).id, saved.id, "押し直しても同じ頼みを返す");
  assert.equal(listSkills().length, 1);
  assert.equal(skillCards()[0].applied, true);
  assert.throws(() => dismissProposal(card.id), /もう登録した札です/);
  await turn("ありがとう");
  const line = appLine(s.sent);
  assert.ok(line.includes("頼み『夜の部』の札は、人間が押して登録しました。"), line);
  assert.ok(line.includes("登録した頼み: 夜の部"), line);
});

test("頼みの札(ある名前): 前の手順と新しい手順を出す。外すと変えない。外した札は押せない", async () => {
  reset();
  addSkill({ name: "Night", steps: "前の手順" });
  const s = script([reply([use("tu_u", "propose_skill", { name: "ｎｉｇｈｔ", steps: "新しい手順" })], "tool_use"), reply([text("直す札を出しました。")]), reply([text("はい。")])]);
  setChatModelForTest(s.call);
  await turn("night の手順を変えたい");
  assert.equal(s.sent[1].messages.at(-1)!.content[0].content, "頼み『Night』の手順を直す札を出しました。人間が押すと直ります。まだ直していません。");
  const [card] = skillCards();
  assert.equal(card.name, "Night", "今の名前で出す");
  assert.equal(card.oldSteps, "前の手順");
  assert.equal(card.steps, "新しい手順");
  dismissProposal(card.id);
  assert.equal(findSkill("Night")?.steps, "前の手順");
  assert.throws(() => saveSkillFromProposal(card.id), /外した札です/);
  assert.equal(skillCards()[0].dismissed, true);
  await turn("やっぱりいい");
  assert.ok(appLine(s.sent).includes("頼み『Night』の札は、人間が外しました(登録しない)。"));
});

test("頼みの札を押す: ある名前の札は手順を直す。札を出した後に人間が同じ名前を足していても、札の手順にする", async () => {
  reset();
  addSkill({ name: "夜の部", steps: "前の手順" });
  const s = script([reply([use("tu_a", "propose_skill", { name: "夜の部", steps: NIGHT }), use("tu_b", "propose_skill", { name: "朝の部", steps: MORNING })], "tool_use"), reply([text("2枚出しました。")])]);
  setChatModelForTest(s.call);
  await turn("夜の部と朝の部を覚えて");
  const [fix, add] = skillCards();
  assert.equal(fix.oldSteps, "前の手順");
  assert.equal(add.oldSteps, null);
  saveSkillFromProposal(fix.id);
  assert.equal(findSkill("夜の部")?.steps, NIGHT);
  addSkill({ name: "朝の部", steps: "人間が先に書いた手順" });
  saveSkillFromProposal(add.id);
  assert.equal(findSkill("朝の部")?.steps, MORNING);
  assert.equal(listSkills().length, 2);
});

test("頼みの札の断り: 同じ手順で登録済み・同じ返事で同じ名前・この話のまだ押されていない同じ札・形の違い", async () => {
  reset();
  addSkill({ name: "夜の部", steps: NIGHT });
  const same = await runChatTool("propose_skill", { name: "夜の部", steps: ` ${NIGHT} ` });
  assert.equal(same.isError, true);
  assert.equal(same.content, "頼みの札を出せませんでした。『夜の部』は、もう同じ手順で登録してあります。");
  const first = await runChatTool("propose_skill", { name: "朝の部", steps: MORNING });
  assert.equal(first.isError, false);
  const twice = await runChatTool("propose_skill", { name: "朝の部", steps: "別の手順" }, { earlier: [first] as ToolOutcome[] });
  assert.equal(twice.isError, true);
  assert.match(twice.content, /同じ名前の頼みの札を、この返事でもう出しています/);
  const long = await runChatTool("propose_skill", { name: "あ".repeat(21), steps: "x" });
  assert.equal(long.isError, true);
  assert.equal(long.content, "頼みの札を出せませんでした。頼みの名前は20字までです(今 21字)");
  assert.match((await runChatTool("propose_skill", { name: "昼の部", steps: "" })).content, /頼みの手順を書いてください/);
  assert.match((await runChatTool("propose_skill", { name: "昼の部" })).content, /入力が決まりと違います: steps/);
  // この話のまだ押されていない札
  const s = script([reply([use("tu_1", "propose_skill", { name: "朝の部", steps: MORNING })], "tool_use"), reply([text("出しました。")])]);
  setChatModelForTest(s.call);
  await turn("朝の部を覚えて");
  const convId = chatView().conversation!.id;
  const again = await runChatTool("propose_skill", { name: "朝の部", steps: MORNING }, { conversationId: convId });
  assert.equal(again.isError, true);
  assert.match(again.content, /同じ名前と手順の札を、この話でもう出しています/);
  const other = await runChatTool("propose_skill", { name: "朝の部", steps: "手順を変えた" }, { conversationId: convId });
  assert.equal(other.isError, false, "手順が違えば、出し直せる");
  dismissProposal(skillCards()[0].id);
  assert.equal((await runChatTool("propose_skill", { name: "朝の部", steps: MORNING }, { conversationId: convId })).isError, false, "外した札とは比べない");
});

test(`頼みの札の上限: ${SKILL_MAX}個ある時は、新しい名前の札を断る(ある名前を直す札は出せる)。押した時も足さない`, async () => {
  reset();
  addSkill({ name: "最後の部", steps: "x" });
  const s = script([reply([use("tu_m", "propose_skill", { name: "新しい部", steps: "y" })], "tool_use"), reply([text("出しました。")])]);
  setChatModelForTest(s.call);
  await turn("新しい部を覚えて");
  const [card] = skillCards();
  for (let i = 2; i <= SKILL_MAX; i++) addSkill({ name: `頼み${i}`, steps: `手順${i}` });
  const over = await runChatTool("propose_skill", { name: "もう1つ", steps: "z" });
  assert.equal(over.isError, true);
  assert.match(over.content, /20個まで登録でき、もう20個あります/);
  assert.equal((await runChatTool("propose_skill", { name: "最後の部", steps: "直した" })).isError, false, "ある名前を直す札は出せる");
  assert.throws(() => saveSkillFromProposal(card.id), /20個まで登録できます/, "上限を越える札は、押しても足さない");
  assert.equal(skillCards()[0].applied, false);
  assert.equal(listSkills().length, SKILL_MAX);
});

test("札の口: save で登録する。AI の鍵は断る", async () => {
  reset();
  const s = script([reply([use("tu_r", "propose_skill", { name: "夜の部", steps: NIGHT })], "tool_use"), reply([text("出しました。")])]);
  setChatModelForTest(s.call);
  await turn("夜の部を覚えて");
  const [id] = cardIds();
  const post = (body: unknown, headers: Record<string, string> = {}) => proposalPost(req(`/api/chat/proposals/${id}`, "POST", body, headers), idParams(id));
  process.env.API_TOKEN = "sk-1225";
  try {
    assert.equal((await post({ action: "save" }, { authorization: "Bearer sk-1225", "x-actor-id": "claude-code:sk1225" })).status, 403);
  } finally {
    delete process.env.API_TOKEN;
  }
  assert.equal(listSkills().length, 0);
  const task = await post({ action: "task" });
  assert.equal(task.status, 400, "頼みの札はタスクにしない");
  const res = await post({ action: "save" });
  assert.equal(res.status, 200);
  assert.equal(((await res.json()) as { skill: { name: string } }).skill.name, "夜の部");
  assert.equal(findSkill("夜の部")?.steps, NIGHT);
  const bad = await post({ action: "x" });
  assert.match(((await bad.json()) as { error: string }).error, /task・apply・save・dismiss/);
});

// ---- 道具の形と決まり文 ----

test("道具: get_skill と propose_skill は strict で、欄は全部必ず書く。省ける欄の数は23(#1245 と #1510 で2つずつ足した)。名前の順", () => {
  type Schema = { type?: unknown; anyOf?: unknown[]; properties?: Record<string, Schema>; required?: string[]; items?: Schema; additionalProperties?: boolean };
  const optional = (s: Schema): number =>
    Object.entries(s.properties ?? {}).reduce((n, [name, p]) => n + ((s.required ?? []).includes(name) ? 0 : 1) + optional(p), 0) + (s.items ? optional(s.items) : 0);
  const strict = CHAT_TOOLS.filter((t) => (t as { strict?: boolean }).strict === true);
  assert.equal(
    strict.reduce((n, t) => n + optional(t.input_schema as unknown as Schema), 0),
    23,
    "strict の道具の省ける欄は23(#1225 では19。#1245 で estimate_min を2つ、#1510 で time を2つ足した。上限24。#1163)"
  );
  assert.ok(strict.length <= 20);
  const get = CHAT_TOOLS.find((t) => t.name === "get_skill") as { strict?: boolean; input_schema: Schema } | undefined;
  const propose = CHAT_TOOLS.find((t) => t.name === "propose_skill") as { strict?: boolean; input_schema: Schema } | undefined;
  assert.equal(get?.strict, true);
  assert.equal(propose?.strict, true);
  assert.deepEqual(Object.keys(get!.input_schema.properties!), ["name"]);
  assert.deepEqual(get!.input_schema.required, ["name"]);
  assert.deepEqual(Object.keys(propose!.input_schema.properties!), ["name", "steps"]);
  assert.deepEqual(propose!.input_schema.required, ["name", "steps"]);
  assert.equal(get!.input_schema.additionalProperties, false);
  assert.equal(propose!.input_schema.additionalProperties, false);
  const names = CHAT_TOOLS.map((t) => t.name);
  assert.deepEqual(names, [...names].sort(), "名前の順(毎回同じ並び)");
});

test("決まり文: 言い換えは get_skill で読み「登録した『名前』で動きます」と先に書く。迷えば聞く。札は2回目か「覚えて」で、押すまで登録しない", () => {
  assert.ok(CHAT_SYSTEM.includes("get_skill で手順を読む"));
  assert.ok(CHAT_SYSTEM.includes("返事の最初に「登録した『名前』で動きます」と書き"));
  assert.ok(CHAT_SYSTEM.includes("頼みなのか・どの頼みなのか迷う時は、動く前に人間に聞く"));
  assert.ok(CHAT_SYSTEM.includes("同じ頼みが話の中で2回以上出た時と、人間が「覚えて」と頼んだ時は、propose_skill で頼みの札を出す"));
  assert.ok(CHAT_SYSTEM.includes("札を出さずに登録した事にしない"));
  assert.ok(CHAT_SYSTEM.includes("【アプリ】が「登録した頼み『名前』です」と伝えた時は、その手順で動く"));
});
