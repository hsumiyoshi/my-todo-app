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
import { addReferenceItem, deleteReferenceItems, getReference, recordReferenceUse, restoreReferenceItems, setReference, updateReferenceItem } from "../lib/reference";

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
  assert.match(logs[0].detail ?? "", /使った型: 未完了は成果ゼロ/);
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

const itemOf = (scene: number, pattern: string) => getReference().scenes.find((s) => s.no === scene)!.items.find((i) => i.pattern === pattern)!;

test("リファレンス(#225): 画面から型を足す。場面の末尾に入り、同じ場面の同じ文言・無い場面・http 以外の URL は断る", () => {
  setReference(SCENES, AI, { replaceAll: true });
  const it = addReferenceItem(3, { pattern: "撤退の線を先に書く", note: "やめる条件を文にする", source: "本", url: "https://example.com/q" }, "human");
  assert.equal(it.uses, 0);
  assert.deepEqual(getReference().scenes[1].items.map((i) => i.pattern), ["判断と決断を分ける", "撤退の線を先に書く"]);
  assert.equal(getReference().updatedBy, "human");
  throwsWith(() => addReferenceItem(3, { pattern: "撤退の線を先に書く", note: "n" }, "human"), /同じ型/);
  throwsWith(() => addReferenceItem(8, { pattern: "p", note: "n" }, "human"), /場面8はありません/);
  throwsWith(() => addReferenceItem(3, { pattern: "p", note: "n", url: "docs/a.md" }, "human"), /http/);
  throwsWith(() => addReferenceItem(3, { pattern: "p", note: "" }, "human"), /一言/);
});

test("リファレンス(#225): 画面から型を直す。文言を変えると使った回数も引き継ぎ、出典は空で消せる", () => {
  setReference(SCENES, AI, { replaceAll: true });
  recordReferenceUse(1, "未完了は成果ゼロ", null, "human");
  const before = itemOf(1, "未完了は成果ゼロ").uses;
  const id = itemOf(1, "未完了は成果ゼロ").id;
  updateReferenceItem(id, { pattern: "終わらせて初めて成果", source: "", url: "" }, "human");
  const it = itemOf(1, "終わらせて初めて成果");
  assert.equal(it.uses, before);
  assert.equal(it.source, undefined);
  assert.equal(it.url, undefined);
  assert.equal(it.note, "完了の形を先に書く");
  throwsWith(() => updateReferenceItem(id, { pattern: "完了条件を相手の言葉のまま書く" }, "human"), /同じ型/);
  throwsWith(() => updateReferenceItem(99999, { note: "n" }, "human"), /ありません/);
});

test("リファレンス(#225): 選んだ型をまとめて消し、取り消すと同じ場所と回数で戻る", () => {
  setReference(SCENES, AI, { replaceAll: true });
  recordReferenceUse(1, "完了条件を相手の言葉のまま書く", null, "human");
  const uses = itemOf(1, "完了条件を相手の言葉のまま書く").uses;
  const ids = [itemOf(1, "完了条件を相手の言葉のまま書く").id, itemOf(3, "判断と決断を分ける").id];
  const deleted = deleteReferenceItems(ids, "human");
  assert.equal(deleted.length, 2);
  assert.deepEqual(getReference().scenes.map((s) => s.no), [1]);
  assert.deepEqual(getReference().scenes[0].items.map((i) => i.pattern), ["未完了は成果ゼロ"]);
  // 画面から戻ってきた中身(JSON を通した物)で戻す
  assert.equal(restoreReferenceItems(JSON.parse(JSON.stringify(deleted)), "human"), 2);
  const sc = getReference().scenes;
  assert.deepEqual(sc.map((s) => s.no), [1, 3]);
  assert.deepEqual(sc[0].items.map((i) => i.pattern), ["未完了は成果ゼロ", "完了条件を相手の言葉のまま書く"]);
  assert.equal(itemOf(1, "完了条件を相手の言葉のまま書く").uses, uses);
  // もう一度戻しても、同じ型は重ねない
  assert.equal(restoreReferenceItems(JSON.parse(JSON.stringify(deleted)), "human"), 0);
  throwsWith(() => deleteReferenceItems([], "human"), /選んで/);
  throwsWith(() => deleteReferenceItems([99999], "human"), /無い型/);
  throwsWith(() => restoreReferenceItems([{ id: 1, scene: 1, sort: 0, sceneTitle: "x", pattern: "p", note: "n", sourceUrl: "file:///etc" }], "human"), /http/);
});
