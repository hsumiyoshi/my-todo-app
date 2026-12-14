/**
 * #1429: 秘書からの質問の中のタスクの番号を、押せばそのタスクが開くリンクにし、横に短い題名を出す。
 * 人間は番号だけでは中身を思い出せず、タスクを自分で開かないと答えられなかった(2026-12-15 の窓の話)
 * - 人間だけが読む口(GET /api/chat の chief.asks・/api/clone/asks)が、番号の題名と ID を refs に添える
 * - 画面は番号の横に短い題名(20字まで)を出す。文に題名がもう書いてある所には重ねない
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { createTask } from "../lib/tasks";
import { REF_TITLE_SHOW, shortRefTitle, titleWrittenNear } from "../lib/taskRefs";
import { REF_TITLES_MAX, refTitles, withRefTitles } from "../lib/taskRefTitles";
import { TextWithTaskRefs } from "../components/CommentBody";
import { GET as chatGet } from "../app/api/chat/route";
import { GET as asksGet } from "../app/api/clone/asks/route";

const req = (url: string, ai = false) =>
  new NextRequest(`http://localhost${url}`, { headers: ai ? { authorization: "Bearer sk-1429", "x-actor-id": "claude-code:c1429" } : {} });

const seedAsk = (text: string, why: string) =>
  getDb().run(
    sql`INSERT INTO clone_asks (text, options, why, status, created_at) VALUES (${text}, ${JSON.stringify(["はい", "いいえ"])}, ${why}, 'open', ${new Date().toISOString()})`
  );

test("短い題名: 20字まで。長い題名は切って「…」。空白はまとめる。絵文字も1字に数える", () => {
  assert.equal(REF_TITLE_SHOW, 20);
  assert.equal(shortRefTitle("チャットが繋がらない"), "チャットが繋がらない");
  assert.equal(shortRefTitle("あ".repeat(20)), "あ".repeat(20), "ちょうど20字は切らない");
  assert.equal(shortRefTitle("あ".repeat(21)), `${"あ".repeat(20)}…`);
  assert.equal(shortRefTitle("  受付の\n札の   重複  "), "受付の 札の 重複");
  assert.equal(shortRefTitle(`${"😀".repeat(21)}`), `${"😀".repeat(20)}…`, "絵文字を途中で切らない");
});

test("題名がもう書いてある所: 番号のすぐ後の「…」と、すぐ前の「…」(と、かっこ)", () => {
  assert.ok(titleWrittenNear("", "「チャット」の件"));
  assert.ok(titleWrittenNear("", " 『チャット』"));
  assert.ok(titleWrittenNear("「チャット」(", ")"));
  assert.ok(titleWrittenNear("「チャット」（", "）"));
  assert.ok(titleWrittenNear("「チャット」 ", ""));
  assert.ok(!titleWrittenNear("", " の件です"));
  assert.ok(!titleWrittenNear("前の件(", ")"));
  assert.ok(!titleWrittenNear("「チャット」の話と ", " の話"), "間に文がある時は、別の題名");
});

test("番号の題名と ID: 文たちに出る番号だけ。無い番号と PR の番号は入れない", () => {
  const a = createTask({ title: "1429 の題名A" }, "human");
  const b = createTask({ title: "1429 の題名B" }, "human");
  const refs = refTitles([`#${a.seq} と #${b.seq} と #99999`, `PR #${a.seq} は数えない。#${a.seq} は重ねない`]);
  assert.deepEqual(Object.keys(refs).sort(), [String(a.seq), String(b.seq)].sort());
  assert.deepEqual(refs[String(a.seq)], { id: a.id, title: "1429 の題名A" });
  assert.deepEqual(refTitles(["番号の無い文"]), {});
  assert.equal(REF_TITLES_MAX, 30);
});

test("質問ごとの refs: 文(text)と聞く訳(why)の番号だけを、その質問に添える", () => {
  const a = createTask({ title: "文の番号" }, "human");
  const b = createTask({ title: "訳の番号" }, "human");
  const c = createTask({ title: "別の質問の番号" }, "human");
  const [q1, q2] = withRefTitles([
    { text: `#${a.seq} を先にしますか`, why: `#${b.seq} と重なるため` },
    { text: `#${c.seq} はどうしますか`, why: "訳" },
  ]);
  assert.deepEqual(Object.keys(q1.refs).sort(), [String(a.seq), String(b.seq)].sort());
  assert.equal(q1.refs[String(b.seq)].title, "訳の番号", "聞く訳の番号も");
  assert.deepEqual(Object.keys(q2.refs), [String(c.seq)], "ほかの質問の番号は入れない");
  assert.equal(q1.text, `#${a.seq} を先にしますか`, "文は変えない");
});

test("口: GET /api/chat の chief.asks と /api/clone/asks が、番号の題名と ID を添える。AI の鍵は今までどおり断る", async () => {
  getDb().run(sql`DELETE FROM clone_asks`);
  const t = createTask({ title: "窓で開くタスク" }, "human");
  seedAsk(`#${t.seq} を今週に入れますか`, "決め方を確かめたい");
  const chat = (await (await chatGet(req("/api/chat"))).json()) as { chief: { asks: { text: string; refs: Record<string, { id: string; title: string }> }[] } };
  assert.equal(chat.chief.asks.length, 1);
  assert.deepEqual(chat.chief.asks[0].refs, { [String(t.seq)]: { id: t.id, title: "窓で開くタスク" } });
  const asks = (await (await asksGet(req("/api/clone/asks"))).json()) as { asks: { refs: Record<string, { title: string }> }[] };
  assert.equal(asks.asks[0].refs[String(t.seq)].title, "窓で開くタスク");
  process.env.API_TOKEN = "sk-1429";
  try {
    assert.equal((await asksGet(req("/api/clone/asks", true))).status, 403, "題名を返す口は、人間だけ");
    assert.equal((await chatGet(req("/api/chat", true))).status, 403);
  } finally {
    delete process.env.API_TOKEN;
  }
});

test("画面: 番号はリンクになり、横に短い題名が出る。文に題名がある所には重ねない。題名の無い番号はリンクだけ", () => {
  const refs = { "12": { id: "id-12", title: "あ".repeat(25) }, "13": { id: "id-13", title: "十三の題名" } };
  const html = renderToStaticMarkup(
    React.createElement(TextWithTaskRefs, { text: "#12 を先に。#13「十三の題名」は後。#14 も見る", refs })
  );
  assert.match(html, /<button[^>]*class="task-ref"[^>]*>#12<span class="task-ref-title">「あ{20}…」<\/span><\/button>/, "番号と題名を一緒に押せる");
  assert.match(html, /<button[^>]*class="task-ref"[^>]*>#13<\/button>「十三の題名」/, "文に題名があれば重ねない");
  assert.match(html, /<button[^>]*class="task-ref"[^>]*>#14<\/button>/, "題名の無い番号もリンクにする");
  assert.equal((html.match(/task-ref-title/g) ?? []).length, 1);
  const plain = renderToStaticMarkup(React.createElement(TextWithTaskRefs, { text: "#12 を先に" }));
  assert.doesNotMatch(plain, /task-ref-title/, "refs が無い所(ほかの画面)は今までどおり");
});
