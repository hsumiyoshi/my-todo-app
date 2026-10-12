/**
 * 逆引きリファレンス(仕事の節目で当てる型)のテスト。
 * 丸ごとの入れ替え・入力の検証・当てた記録(回数の引き継ぎと、タスクの履歴への1行)を固定する
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { and, eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog } from "../lib/schema";
import { createTask, ValidationError } from "../lib/tasks";
import { getReference, recordReferenceUse, setReference } from "../lib/reference";

const AI = "ai:claude-code:haruki";
const throwsWith = (fn: () => unknown, re: RegExp) =>
  assert.throws(fn, (e: unknown) => e instanceof ValidationError && re.test(e.message));

const SCENES = [
  {
    no: 1,
    title: "作業に着手するとき",
    when: "タスクに着手する・完了条件を書く",
    items: [
      { pattern: "未完了は成果ゼロ", note: "完了の形を先に書く", source: "仕事を前に進めるためのコツ", url: "https://example.com/a" },
      { pattern: "完了条件を相手の言葉のまま書く", note: "置き換えると求められたものが消える", source: "CLAUDE.md" },
    ],
  },
  { no: 3, title: "決めるとき", items: [{ pattern: "判断と決断を分ける", note: "情報で決まるものは判断" }] },
];

test("リファレンス: 丸ごと入れ替えて、場面の順に返す", () => {
  assert.deepEqual(setReference(SCENES, AI), { scenes: 2, items: 3, removed: 0 });
  const r = getReference();
  assert.deepEqual(r.scenes.map((s) => s.no), [1, 3]);
  assert.equal(r.scenes[0].items[0].url, "https://example.com/a");
  assert.equal(r.scenes[0].when, "タスクに着手する・完了条件を書く");
  assert.equal(r.updatedBy, AI);
});

test("リファレンス: 入力を確かめる(場面の重なり・空の型・http 以外の URL)", () => {
  throwsWith(() => setReference([], AI), /scenes/);
  throwsWith(() => setReference([SCENES[1], SCENES[1]], AI), /重なって/);
  throwsWith(() => setReference([{ no: 2, title: "x", items: [] }], AI), /items/);
  throwsWith(() => setReference([{ no: 2, title: "x", items: [{ pattern: "p", note: "n", url: "service/a.md" }] }], AI), /http/);
  throwsWith(() => setReference([{ no: 2, title: "x", items: [{ pattern: "", note: "n" }] }], AI), /pattern/);
  // 失敗しても前の内容は残る
  assert.equal(getReference().scenes.length, 2);
});

test("リファレンス: 当てるとタスクの履歴に1行残り、入れ替えても文言が同じなら回数を引き継ぐ", () => {
  setReference(SCENES, AI);
  const t = createTask({ title: "当てる先", status: "doing" }, "human");
  assert.equal(recordReferenceUse(1, "未完了は成果ゼロ", t.id, "human").uses, 1);
  assert.equal(recordReferenceUse(1, "未完了は成果ゼロ", null, "human").uses, 2);
  const logs = getDb()
    .select()
    .from(activityLog)
    .where(and(eq(activityLog.taskId, t.id), eq(activityLog.action, "reference")))
    .all();
  assert.equal(logs.length, 1);
  assert.match(logs[0].detail ?? "", /当てた型: 未完了は成果ゼロ/);
  // コメントにはしない(AI担当のタスクで人間からの指示として扱われる)
  assert.equal(getDb().select().from(activityLog).where(and(eq(activityLog.taskId, t.id), eq(activityLog.action, "comment"))).all().length, 0);
  // 型が減る入れ替えは replaceAll の時だけ通す(merge の付け忘れで全部消えた)
  throwsWith(() => setReference([{ ...SCENES[0], items: [SCENES[0].items[0]] }], AI), /merge: true/);
  assert.equal(getReference().scenes.length, 2);
  assert.equal(setReference([{ ...SCENES[0], items: [SCENES[0].items[0]] }], AI, { replaceAll: true }).removed, 2);
  assert.equal(getReference().scenes[0].items[0].uses, 2);
  throwsWith(() => recordReferenceUse(3, "判断と決断を分ける", null, "human"), /ありません/);
  throwsWith(() => recordReferenceUse(1, "未完了は成果ゼロ", "no-such-task", "human"), /タスク/);
});

test("リファレンス(#168): merge は渡した型だけを足す・直し、他の場面・型と当てた回数は残す", () => {
  setReference(SCENES, AI);
  recordReferenceUse(1, "未完了は成果ゼロ", null, "human");
  const before = getReference().scenes[0].items[0].uses;
  const r = setReference(
    [
      {
        no: 1,
        items: [
          { pattern: "未完了は成果ゼロ", note: "完了の形を先に書き、途中で止めない" },
          { pattern: "新しい型", note: "末尾に足す" },
        ],
      },
    ],
    AI,
    { merge: true }
  );
  assert.deepEqual(r, { scenes: 2, items: 4, added: 1, updated: 1 });
  const sc = getReference().scenes;
  assert.deepEqual(sc.map((s) => s.no), [1, 3]);
  // 場面の名前・こんなときは、省けば今のまま
  assert.equal(sc[0].title, "作業に着手するとき");
  assert.equal(sc[0].when, "タスクに着手する・完了条件を書く");
  assert.deepEqual(sc[0].items.map((i) => i.pattern), ["未完了は成果ゼロ", "完了条件を相手の言葉のまま書く", "新しい型"]);
  assert.equal(sc[0].items[0].note, "完了の形を先に書き、途中で止めない");
  assert.equal(sc[0].items[0].uses, before);
  // 渡さなかった場面3は消えない
  assert.equal(sc[1].items[0].pattern, "判断と決断を分ける");
});

test("リファレンス(#168): merge で新しい場面を足す時は title が要る。上限は書き込んだ後の件数で見る", () => {
  setReference(SCENES, AI, { replaceAll: true });
  throwsWith(() => setReference([{ no: 5, items: [{ pattern: "p", note: "n" }] }], AI, { merge: true }), /title/);
  setReference([{ no: 5, title: "人に届けるとき", items: [{ pattern: "p", note: "n" }] }], AI, { merge: true });
  assert.deepEqual(getReference().scenes.map((s) => s.no), [1, 3, 5]);
  const many = Array.from({ length: 29 }, (_, i) => ({ pattern: `型${i}`, note: "n" }));
  throwsWith(() => setReference([{ no: 1, items: many }], AI, { merge: true }), /30件/);
  // 丸ごと入れ替え(merge なし)では、場面の title を省けない
  throwsWith(() => setReference([{ no: 1, items: [{ pattern: "p", note: "n" }] }], AI), /title/);
  assert.equal(getReference().scenes[0].items.length, 2);
});
