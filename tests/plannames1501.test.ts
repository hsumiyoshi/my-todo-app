/**
 * #1501 計画の名前を、中身が分かる名前にする。人間は3つの AI の案を「この案で変える」と決めた(質問671)。
 * 段の題名の頭の【名前】を長くすると、全部の段の題名が長くなる。そこで、名前だけを別の欄に持つ形を選んだ(質問673 の A)。
 * 名前は計画のメモ(#736)の欄の1つ。計画カード(/api/plans の name)・テーマのページ・AI の読む計画の一覧に出る
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { createTask } from "../lib/tasks";
import { NAME_MAX, planNotes, setPlanNote } from "../lib/planNotes";
import { NOTE_FIELDS, NOTE_MAX, noteMax, planDisplayName } from "../lib/planNoteFields";
import { getPlans } from "../lib/clone/tools";
import { PUT as noteRoute } from "../app/api/plans/note/route";
import { GET as plansRoute } from "../app/api/plans/route";

const clear = () => {
  getDb().run(sql`DELETE FROM tasks`);
  getDb().run(sql`DELETE FROM plan_notes`);
};
let ms = 0;
const tick = () => {
  const until = Date.now() + 3;
  while (Date.now() < until) ms++;
};
const req = (method: string, url: string, body?: unknown) =>
  new NextRequest(`http://localhost${url}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

test("名前の欄: 書く・読む。名前だけのメモも残る。全部空にすると消える", () => {
  clear();
  assert.deepEqual([...NOTE_FIELDS], ["name", "purpose", "finish", "why"], "名前はメモの欄の頭");
  const n = setPlanNote("label:目利き", { name: "腕の部品の良し悪しを見分ける" }, "human");
  assert.equal(n?.name, "腕の部品の良し悪しを見分ける");
  assert.deepEqual([n?.purpose, n?.finish, n?.why], ["", "", ""]);
  assert.equal(planNotes(["label:目利き"]).get("label:目利き")?.name, "腕の部品の良し悪しを見分ける", "名前だけでも残る");
  // ほかの欄を書いても、名前は残る(渡した欄だけを変える)
  setPlanNote("label:目利き", { purpose: "部品を選べるようになる" }, "ai:claude-code:x");
  const both = planNotes(["label:目利き"]).get("label:目利き");
  assert.deepEqual([both?.name, both?.purpose, both?.updatedBy], ["腕の部品の良し悪しを見分ける", "部品を選べるようになる", "ai:claude-code:x"]);
  // 名前を変えても、ほかの欄は残る
  setPlanNote("label:目利き", { name: "  腕の部品を\n見分ける " }, "human");
  assert.equal(planNotes(["label:目利き"]).get("label:目利き")?.name, "腕の部品を 見分ける", "改行は1行にまとめ、前後の空白を外す");
  assert.equal(planNotes(["label:目利き"]).get("label:目利き")?.purpose, "部品を選べるようになる");
  // 全部空にすると消える。名前が残っている間は消えない
  assert.ok(setPlanNote("label:目利き", { purpose: "" }, "human"), "名前が残るので消えない");
  assert.equal(setPlanNote("label:目利き", { name: "" }, "human"), null, "名前も空になったら消える");
  assert.equal(planNotes().has("label:目利き"), false);
});

test("名前の長さ: 30字まで。超えると、名前の言葉で断る。ほかの欄は200字のまま", () => {
  clear();
  assert.equal(NAME_MAX, 30);
  assert.equal(noteMax("name"), NAME_MAX);
  assert.equal(noteMax("purpose"), NOTE_MAX);
  assert.equal(noteMax("why"), NOTE_MAX);
  assert.throws(() => setPlanNote("label:a", { name: "あ".repeat(NAME_MAX + 1) }, "human"), /名前は30字までです\(スマホで1行に収まる長さ/);
  assert.throws(() => setPlanNote("label:a", { purpose: "あ".repeat(NOTE_MAX + 1) }, "human"), /目的は200字までです\(長い文は/);
  assert.ok(setPlanNote("label:a", { name: "あ".repeat(NAME_MAX) }, "human"), "ちょうど30字は通る");
  assert.ok(setPlanNote("label:a", { purpose: "あ".repeat(NOTE_MAX) }, "human"), "目的は200字まで通る");
  assert.throws(() => setPlanNote("label:a", { name: 3 as unknown as string }, "human"), /名前は文字で送ってください/);
});

test("画面に出す名前: 名前の欄があればそれ。無ければタスクから見つけた名前(【】の計画は囲む)", () => {
  const label = { kind: "label", title: "目利き" };
  const parent = { kind: "parent", title: "子どもの絵の館" };
  assert.equal(planDisplayName(label, { name: "腕の部品の良し悪しを見分ける" }), "腕の部品の良し悪しを見分ける");
  assert.equal(planDisplayName(label, null), "【目利き】");
  assert.equal(planDisplayName(label, undefined), "【目利き】");
  assert.equal(planDisplayName(label, { name: "" }), "【目利き】", "空の名前は無い物として扱う");
  assert.equal(planDisplayName(label, { name: "   " }), "【目利き】", "空白だけの名前も無い物として扱う");
  assert.equal(planDisplayName(label, { name: null }), "【目利き】");
  assert.equal(planDisplayName(label, null, false), "目利き", "ホームの計画カードは【】で囲まない");
  assert.equal(planDisplayName(parent, null), "子どもの絵の館", "親子の計画は囲まない");
  assert.equal(planDisplayName(parent, { name: " 家族で試す " }, false), "家族で試す");
});

test("画面の口: PUT /api/plans/note で名前を書き、GET /api/plans の計画に name が付く。長すぎる名前は400", async () => {
  clear();
  createTask({ title: "【NM1501 目利き】1-4 比べる", status: "todo" }, "human");
  tick();
  createTask({ title: "【NM1501 目利き】2-1 並べる", status: "todo" }, "human");
  tick();
  createTask({ title: "【NM1501 古い】本を選ぶ", status: "todo" }, "human");
  tick();
  createTask({ title: "【NM1501 古い】読む", status: "todo" }, "human");
  const put = await noteRoute(req("PUT", "/api/plans/note", { key: "label:NM1501 目利き", name: "腕の部品の良し悪しを見分ける" }));
  assert.equal(put.status, 200);
  assert.equal(((await put.json()) as { note: { name: string } }).note.name, "腕の部品の良し悪しを見分ける");
  assert.equal((await noteRoute(req("PUT", "/api/plans/note", { key: "label:NM1501 目利き", name: "あ".repeat(NAME_MAX + 1) }))).status, 400);
  const plans = ((await (await plansRoute(req("GET", "/api/plans"))).json()) as { plans: { key: string; title: string; name: string | null }[] }).plans;
  const named = plans.find((p) => p.key === "label:NM1501 目利き");
  assert.equal(named?.name, "腕の部品の良し悪しを見分ける");
  assert.equal(named?.title, "NM1501 目利き", "タスクから見つけた名前(title)は変えない");
  assert.equal(plans.find((p) => p.key === "label:NM1501 古い")?.name, null, "名前の無い計画は null");
  // メモはあるが名前は空の計画も null(画面は「名前が無い」として、タスクから見つけた名前を出す)
  await noteRoute(req("PUT", "/api/plans/note", { key: "label:NM1501 古い", purpose: "本を1冊読む" }));
  const again = ((await (await plansRoute(req("GET", "/api/plans"))).json()) as { plans: { key: string; name: string | null }[] }).plans;
  assert.equal(again.find((p) => p.key === "label:NM1501 古い")?.name, null, "空の名前も null");
  // 段の題名は変わらない
  const titles = getDb().all<{ title: string }>(sql`SELECT title FROM tasks WHERE title LIKE '%NM1501 目利き%' ORDER BY title`);
  assert.deepEqual(
    titles.map((t) => t.title),
    ["【NM1501 目利き】1-4 比べる", "【NM1501 目利き】2-1 並べる"]
  );
});

test("AI の読む計画の一覧: 名前があれば名前で呼び、段の題名での呼び方を添える", () => {
  clear();
  createTask({ title: "【NM1501 目利き】1-4 比べる", status: "todo" }, "human");
  tick();
  createTask({ title: "【NM1501 目利き】2-1 並べる", status: "todo" }, "human");
  tick();
  createTask({ title: "【NM1501 古い】本を選ぶ", status: "todo" }, "human");
  tick();
  createTask({ title: "【NM1501 古い】読む", status: "todo" }, "human");
  const parent = createTask({ title: "NM1501 絵の館", status: "todo" }, "human");
  createTask({ title: "NM1501 実機に入れる", status: "todo", parentId: parent.id }, "human");
  setPlanNote("label:NM1501 目利き", { name: "腕の部品の良し悪しを見分ける" }, "human");
  setPlanNote(parent.id, { name: "子どもの絵の館を家族で試す" }, "human");
  const text = getPlans();
  assert.ok(text.includes("計画「腕の部品の良し悪しを見分ける」(タスクの題名では 【NM1501 目利き】)(タスク2件のうち0件が済み)"), text);
  assert.ok(text.includes("計画「子どもの絵の館を家族で試す」(タスクの題名では 「NM1501 絵の館」)"), text);
  assert.ok(text.includes("計画「NM1501 古い」(タスク2件のうち0件が済み)"), "名前の無い計画は前のまま");
});
