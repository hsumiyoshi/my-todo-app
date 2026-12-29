/**
 * #1811: 質問に答える欄(タスクの窓・質問箱・AI の画面)から、写真やファイルを添えて答える。
 * 選択肢を選んだ答えに物を添えても、選択肢を選んだ答えとして数え、秘書の案と同じなら「案と違う」と言わない
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { createTask, getTask, getTaskActivity, humanAwaitsReply } from "../lib/tasks";
import { answerIsOption, askQuestion, type ApiQuestion } from "../lib/questions";
import { answerToSend, ARCHIVE_OPTION } from "../lib/answerTarget";
import { draftTargets, getDraft, proposeDrafts } from "../lib/clone/drafts";
import { POST as answerRoute } from "../app/api/questions/[id]/answer/route";
import { POST as commentRoute } from "../app/api/tasks/[id]/comments/route";

const AI = "claude-code:qa1811";
const CSV = Buffer.from("場所,幅\n上,60\n");
let n = 0;
function ask(options: string[] = ["白", "木の色"]) {
  const t = createTask({ title: `QA1811 ${++n}`, status: "todo", assigneeType: "ai", assigneeId: AI }, "human");
  return { t, q: askQuestion(t.id, `棚の色はどちらにしますか(${n})`, options, `ai:${AI}`) };
}
/** 画面と同じ multipart。ブラウザは、文の改行を CRLF に替えて送る */
function form(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.append(k, v.replace(/\n/g, "\r\n"));
  f.append("files", new Blob([new Uint8Array(CSV)], { type: "text/csv" }), "寸法.csv");
  return f;
}
const post = async (q: ApiQuestion, fields: Record<string, string>) => {
  const res = await answerRoute(new NextRequest(`http://localhost/api/questions/${q.id}/answer`, { method: "POST", body: form(fields) }), { params: Promise.resolve({ id: String(q.id) }) });
  assert.equal(res.status, 200, await res.clone().text());
  return (await res.json()) as { question: { answer: string }; differedDraft?: number; files?: number };
};
function draft(q: ApiQuestion, option: number): number {
  const o = proposeDrafts([{ target: "question", id: q.id, option, reason: "前に同じ形で決めた" }], draftTargets(), null);
  assert.equal(o.added.length, 1, JSON.stringify(o));
  return o.added[0].id;
}
const NOTE = "📎 ファイル 1個を添えました(get_files で from=1 から読む): 寸法.csv";

test("選択肢に物を添えても、その選択肢を選んだ答えになる", async () => {
  const { q } = ask();
  const got = await post(q, { answer: "木の色" });
  assert.equal(got.files, 1);
  assert.equal(got.question.answer, `木の色\n\n${NOTE}`);
  assert.ok(answerIsOption(got.question.answer, "木の色"));
});

test("書いて答える選択肢: 2行目からの文の改行は LF のまま。1行目で選択肢と分かる", async () => {
  const { q } = ask(["今のまま", "その他(書いて答える)"]);
  const got = await post(q, { answer: "その他(書いて答える)\n1行目\n2行目" });
  assert.equal(got.question.answer, `その他(書いて答える)\n1行目\n2行目\n\n${NOTE}`);
  assert.ok(answerIsOption(got.question.answer, "その他(書いて答える)"));
});

test("コメントに物を添えた時も、文の改行は LF のまま", async () => {
  const t = createTask({ title: "QA1811 コメント", status: "todo" }, "human");
  const res = await commentRoute(new NextRequest(`http://localhost/api/tasks/${t.id}/comments`, { method: "POST", body: form({ text: "1行目\n2行目" }) }), { params: Promise.resolve({ id: t.id }) });
  assert.equal(res.status < 300, true, await res.clone().text());
  const said = JSON.parse(getTaskActivity(t.id).find((a) => a.action === "comment")!.detail!) as { text: string };
  assert.ok(said.text.startsWith("1行目\n2行目\n"), JSON.stringify(said.text));
});

test("秘書の案: 同じ答えに物を添えただけなら、案のとおり。直して送ると「直した」、ほかの答えは「違う」", async () => {
  getDb().run(sql`UPDATE tasks SET status = 'archived' WHERE status <> 'archived'`);
  const same = ask();
  const d1 = draft(same.q, 1);
  assert.equal((await post(same.q, { answer: "白", fromDraft: String(d1) })).differedDraft, undefined);
  assert.equal(getDraft(d1)!.status, "used");
  const edited = ask();
  const d2 = draft(edited.q, 1);
  assert.equal((await post(edited.q, { answer: "白。ただし角だけ木の色", fromDraft: String(d2) })).differedDraft, d2);
  assert.equal(getDraft(d2)!.status, "edited");
  const other = ask();
  const d3 = draft(other.q, 1);
  assert.equal((await post(other.q, { answer: "" })).differedDraft, d3, "文が無く、物だけの答え");
  assert.equal(getDraft(d3)!.status, "other");
});

test("「Archive する」に物を添えても、片付く", async () => {
  const { t, q } = ask([ARCHIVE_OPTION, "残す"]);
  await post(q, { answer: ARCHIVE_OPTION });
  assert.equal(getTask(t.id)?.status, "archived");
});

test("「送る」で送る答え: 選択肢を選んで文が空なら、その選択肢。文があれば、書いた文", () => {
  assert.deepEqual(answerToSend(null, "木の色"), { answer: "木の色", byOption: false });
  assert.deepEqual(answerToSend(null, ""), { answer: "", byOption: false });
  assert.deepEqual(answerToSend("白", " "), { answer: "白", byOption: true });
  assert.deepEqual(answerToSend("白", "角だけ木の色"), { answer: "角だけ木の色", byOption: false });
  assert.deepEqual(answerToSend("その他(書いて答える)", "黒"), { answer: "その他(書いて答える)\n黒", byOption: true });
  assert.deepEqual(answerToSend("その他(書いて答える)", ""), { answer: "その他(書いて答える)", byOption: true });
});

test("選択肢に物を添えただけの答えには、AI の受け取りの返事を通知しない。自分の言葉か、物で答えた時は通知する", async () => {
  const W = "その他(書いて答える)";
  const cases: [string, boolean][] = [["木の色", false], ["木の色にして、角は白", true], ["", true], [W, true], [`${W}\n黒`, true]];
  for (const [answer, awaits] of cases) {
    const { t, q } = ask(["白", "木の色", W]);
    await post(q, { answer });
    assert.equal(humanAwaitsReply(t.id), awaits, answer);
  }
});
