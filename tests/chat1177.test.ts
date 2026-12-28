/**
 * #1177: 受付のチャットに写真を添える。人間は「受付チャットに画像を添付できるようにする」と頼んだ。
 * 終わりの形: 入力欄から写真を添えられる(スマホはカメラか選ぶ)・受付が写真を読み、札を出せる・スマホでも動く。
 * Claude API は偽のモデル(setChatModelForTest)で受ける。本物には送らない
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { getTask } from "../lib/tasks";
import { listAttachments } from "../lib/attachments";
import { apiMessages, chatView, closeConversation, openConversation, taskFromLine, taskFromProposal, type ChatItem } from "../lib/chat/store";
import { chatImage, GONE_PHOTO, purgeChatImages } from "../lib/chat/images";
import { CHAT_SYSTEM } from "../lib/chat/prompt";
import { CHAT_TOOLS, runChatTool } from "../lib/chat/tools";
import { runChatTurn, setChatModelForTest, type ChatEvent, type ModelCall, type ModelReply } from "../lib/chat/turn";

const USAGE = { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
const reply = (content: unknown[], stop: string = "end_turn"): ModelReply => ({ content, stop_reason: stop, model: "claude-opus-5-6", usage: USAGE });
const text = (t: string) => ({ type: "text", text: t, citations: null });
const use = (id: string, name: string, input: unknown) => ({ type: "tool_use", id, name, input });

/** 中身の頭だけ JPEG・PNG の形をした写真(種類は中身の頭で決まる) */
const jpeg = (fill = 1) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, fill)]);
const png = () => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 2)]);

function script(replies: ModelReply[]): { call: ModelCall; sent: Record<string, unknown>[] } {
  const sent: Record<string, unknown>[] = [];
  let i = 0;
  const call: ModelCall = async (params) => {
    sent.push(JSON.parse(JSON.stringify(params)));
    return replies[Math.min(i++, replies.length - 1)];
  };
  return { call, sent };
}

async function turn(t: string, images: { data: Buffer; width?: number; height?: number }[] = [], now?: Date): Promise<ChatEvent[]> {
  const events: ChatEvent[] = [];
  await runChatTurn(t, (e) => events.push(e), now, images);
  return events;
}

function reset() {
  const db = getDb();
  for (const t of ["chat_messages", "chat_proposals", "chat_conversations", "chat_usage", "chat_settings", "chat_images"]) db.run(sql.raw(`DELETE FROM ${t}`));
  setChatModelForTest(null);
}

type Msg = { role: string; content: { type: string; text?: string; source?: { type: string; media_type: string; data: string } }[] };
const lastUser = (sent: Record<string, unknown>) => (sent.messages as Msg[]).filter((m) => m.role === "user").at(-1)!;
const items = () => chatView().conversation?.items ?? [];
const humans = () => items().filter((i): i is Extract<ChatItem, { kind: "human" }> => i.kind === "human");
const cards = () => items().filter((i): i is Extract<ChatItem, { kind: "proposal" }> => i.kind === "proposal");

test("#1177 写真: 文の前に画像(base64)で送り、【アプリ】の文で枚数を伝える。写真は発言と別に置き、画面には id と大きさだけ出す", async () => {
  reset();
  const s = script([reply([text("チラシを読みました。")])]);
  setChatModelForTest(s.call);
  await turn("このチラシの件", [
    { data: jpeg(), width: 1280, height: 960 },
    { data: png(), width: 800, height: 600 },
  ]);
  const u = lastUser(s.sent[0]);
  assert.deepEqual(
    u.content.map((b) => b.type),
    ["text", "image", "image", "text"]
  );
  assert.match(u.content[0].text!, /人間は写真を2枚添えました。/);
  assert.deepEqual(u.content[1].source, { type: "base64", media_type: "image/jpeg", data: jpeg().toString("base64") });
  assert.equal(u.content[2].source!.media_type, "image/png", "種類は中身から決める");
  assert.equal(u.content[3].text, "このチラシの件");
  // 発言の JSON には写真の印だけを置く(画像の中身は入れない)
  const row = getDb().get<{ content: string }>(sql`SELECT content FROM chat_messages WHERE role = 'user' ORDER BY id DESC LIMIT 1`)!;
  assert.ok(!row.content.includes(jpeg().toString("base64")));
  assert.match(row.content, /"chat_image"/);
  const h = humans()[0];
  assert.equal(h.images.length, 2);
  assert.deepEqual([h.images[0].width, h.images[0].height], [1280, 960]);
  assert.deepEqual(chatImage(h.images[0].id)?.data, jpeg());
  assert.equal(chatImage(h.images[1].id)?.mime, "image/png");
  // 続けて話しても、同じ写真は同じ文字で送る(前の分のキャッシュが効く)
  assert.equal(JSON.stringify(apiMessages(openConversation()!.id)[0]), JSON.stringify((s.sent[0].messages as unknown[])[0]));
});

test("#1177 写真だけ: 文が空でも送れる。空の文の欄は送らない(API が断る)。写真だけの発言は「タスクにする」で断る", async () => {
  reset();
  const s = script([reply([text("何をしますか")])]);
  setChatModelForTest(s.call);
  await turn("   ", [{ data: jpeg() }]);
  const u = lastUser(s.sent[0]);
  assert.deepEqual(
    u.content.map((b) => b.type),
    ["text", "image"]
  );
  const h = humans()[0];
  assert.equal(h.text, "");
  assert.equal(h.images.length, 1);
  assert.throws(() => taskFromLine(h.id), /写真やファイルだけの発言は、題名にする文がありません/);
});

test("#1177 断る: 文も写真も無い・画像でない物・多すぎる写真は、何も残さずに断る", async () => {
  reset();
  setChatModelForTest(script([reply([text("x")])]).call);
  await assert.rejects(turn("", []), /話しかける文を書いてください/);
  await assert.rejects(turn("これ", [{ data: Buffer.from("not an image at all") }]), /1枚目は画像ではありません/);
  await assert.rejects(
    turn(
      "多い",
      Array.from({ length: 9 }, () => ({ data: jpeg() }))
    ),
    /写真は1回に8枚まで/
  );
  assert.equal(getDb().get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM chat_messages`)!.n, 0);
  assert.equal(getDb().get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM chat_images`)!.n, 0);
});

test("#1177 自分の発言をタスクにする: 写真もタスクに写し、説明に写真の1行を足す(AI は get_attachments で読む)", async () => {
  reset();
  setChatModelForTest(script([reply([text("はい")])]).call);
  await turn("町内会の回覧を読む\n今週中", [{ data: jpeg(3), width: 640, height: 480 }]);
  const task = taskFromLine(humans()[0].id);
  const atts = listAttachments(task.id);
  assert.equal(atts.length, 1);
  assert.deepEqual([atts[0].mime, atts[0].width, atts[0].height, atts[0].position], ["image/jpeg", 640, 480, 1]);
  assert.match(task.description ?? "", /今週中\n\n📎 写真 1枚を添えました\(get_attachments で from=1 から読む\)\n\n\(秘書との話から\)/);
  // 押し直しても、写真を二重に写さない
  taskFromLine(humans()[0].id);
  assert.equal(listAttachments(task.id).length, 1);
});

test("#1177 札: 写真から読んだ札(with_attachments)だけ、押すと写真をタスクに写す。印の無い札には付けない", async () => {
  reset();
  setChatModelForTest(
    script([
      reply(
        [
          text("札を出します。"),
          use("a", "propose_task", { title: "回覧板を回す", description: "写真の回覧板。隣の家へ", assignee: "human", with_attachments: true }),
          use("b", "propose_task", { title: "牛乳を買う", description: "帰りにスーパーで1本", assignee: "human" }),
        ],
        "tool_use"
      ),
      reply([text("2枚出しました")]),
    ]).call
  );
  await turn("これと、牛乳も", [{ data: jpeg(5) }, { data: jpeg(6) }]);
  const [withPhoto, plain] = cards();
  assert.equal(withPhoto.photos, 2, "押す前に、付ける写真の数を札に出す");
  assert.equal(plain.photos, 0);
  const t1 = taskFromProposal(withPhoto.id);
  assert.equal(listAttachments(t1.id).length, 2);
  assert.match(t1.description ?? "", /📎 写真 2枚を添えました/);
  const t2 = taskFromProposal(plain.id);
  assert.equal(listAttachments(t2.id).length, 0);
  assert.doesNotMatch(t2.description ?? "", /写真/);
  // 押し直しても、写真を二重に写さない
  taskFromProposal(withPhoto.id);
  assert.equal(listAttachments(t1.id).length, 2);
  assert.equal(getTask(t1.id)?.title, "回覧板を回す");
});

test("#1177 札: 前の発言の写真でも付けられる(この話でいちばん新しい写真)。写真の無い話では付けず、受付に伝える", async () => {
  reset();
  setChatModelForTest(
    script([
      reply([text("チラシですね")]),
      reply([text("こちらもチラシですね")]),
      reply([use("a", "propose_task", { title: "説明会に申し込む", description: "チラシの説明会。12/20 まで", assignee: "human", with_attachments: true })], "tool_use"),
      reply([text("札を出しました")]),
    ]).call
  );
  await turn("前のチラシ", [{ data: jpeg(8) }, { data: jpeg(9) }]);
  await turn("見て", [{ data: jpeg(7) }]);
  await turn("さっきのをタスクにして");
  assert.equal(cards()[0].photos, 1, "2枚の前の写真ではなく、いちばん新しい1枚");
  const photoMsg = humans()[1].id;
  assert.equal(getDb().get<{ p: number }>(sql`SELECT photo_message_id AS p FROM chat_proposals`)!.p, photoMsg);

  reset();
  const none = await runChatTool(
    "propose_task",
    { title: "掃除をする", description: "週末に台所", assignee: "human", with_attachments: true },
    { conversationId: 1, attachedMessageId: null }
  );
  assert.equal(none.isError, false);
  assert.equal(none.attachedMessageId, null);
  assert.match(none.content, /この話に写真もファイルも無いので、何も付けません/);
  const some = await runChatTool("propose_task", { title: "洗車する", description: "日曜の朝", assignee: "human", with_attachments: true }, { conversationId: 1, attachedMessageId: 42 });
  assert.equal(some.attachedMessageId, 42);
  assert.match(some.content, /押すと、添えた写真とファイルもタスクに付きます/);
  const off = await runChatTool("propose_task", { title: "庭の草取り", description: "土曜の午後", assignee: "human" }, { conversationId: 1, attachedMessageId: 42 });
  assert.equal(off.attachedMessageId, null, "印の無い札には付けない");
});

test("#1177 消す: 閉じて30日たった話の写真だけ消す。消した写真は、決まった文で送る", async () => {
  reset();
  setChatModelForTest(script([reply([text("はい")])]).call);
  const now = Date.now();
  await turn("古い話", [{ data: jpeg() }], new Date(now - 40 * 86_400_000));
  const oldConv = openConversation()!.id;
  closeConversation(new Date(now - 31 * 86_400_000));
  await turn("新しめの話", [{ data: jpeg() }], new Date(now - 10 * 86_400_000));
  closeConversation(new Date(now - 9 * 86_400_000));
  await turn("今の話", [{ data: jpeg() }], new Date(now));
  assert.equal(purgeChatImages(now), 1);
  assert.equal(getDb().get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM chat_images`)!.n, 2);
  const old = apiMessages(oldConv)[0].content as { type: string; text?: string }[];
  assert.deepEqual(
    old.map((b) => b.type),
    ["text", "text", "text"]
  );
  assert.equal(old[1].text, GONE_PHOTO);
});

test("#1177 決まり文と道具: 写真の読み方を受付に伝え、札の道具に with_attachments がある", () => {
  assert.match(CHAT_SYSTEM, /# 写真/);
  assert.match(CHAT_SYSTEM, /写真から読んだ用事の札は、with_attachments を true にする/);
  assert.match(CHAT_SYSTEM, /推測で埋めずに人間に聞く/);
  const propose = CHAT_TOOLS.find((t) => t.name === "propose_task")!;
  const schema = propose.input_schema as unknown as { properties: Record<string, { type: string }>; required: string[] };
  assert.equal(schema.properties.with_attachments.type, "boolean");
  assert.ok(!schema.required.includes("with_attachments"), "省ける欄");
});
