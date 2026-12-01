/**
 * #1023: 開いている詳細に、別の所(AI・ほかの端末)で変わった値を入れる。書きかけは残す
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { conflictNote, FIELD_LABELS, mergeForm } from "../components/formMerge";

const f = (o: Partial<Record<"title" | "description" | "status" | "dueDate", string>> = {}) => ({
  title: "題",
  description: "説明",
  status: "todo",
  dueDate: "",
  ...o,
});

test("書きかけでない欄は、別の所の値にする", () => {
  const base = f();
  const m = mergeForm(base, f(), f({ description: "AIが直した", status: "doing" }));
  assert.deepEqual(m.form, f({ description: "AIが直した", status: "doing" }));
  assert.deepEqual(m.taken.sort(), ["description", "status"]);
  assert.deepEqual(m.conflicts, []);
});

test("書きかけの欄は残す。別の所でも変わっていれば、重なりとして知らせる", () => {
  const base = f();
  const mine = f({ title: "自分で直した題" });
  const m = mergeForm(base, mine, f({ title: "AIが直した題", description: "AIが直した" }));
  assert.equal(m.form.title, "自分で直した題", "書きかけを残す");
  assert.equal(m.form.description, "AIが直した", "ほかの欄は入れる");
  assert.deepEqual(m.taken, ["description"]);
  assert.deepEqual(m.conflicts, ["title"]);
});

test("書きかけの欄が、別の所で変わっていなければ、知らせない", () => {
  const m = mergeForm(f(), f({ title: "自分で直した題" }), f());
  assert.equal(m.form.title, "自分で直した題");
  assert.deepEqual(m.taken, []);
  assert.deepEqual(m.conflicts, []);
});

test("書きかけと同じ値に、別の所でもなっていれば、重なりにしない", () => {
  const m = mergeForm(f(), f({ title: "同じ題" }), f({ title: "同じ題" }));
  assert.equal(m.form.title, "同じ題");
  assert.deepEqual(m.conflicts, []);
  assert.deepEqual(m.taken, []);
});

test("何も変わっていなければ、何もしない(同じ形を返す)", () => {
  const m = mergeForm(f(), f(), f());
  assert.deepEqual(m.form, f());
  assert.deepEqual([m.taken, m.conflicts], [[], []]);
});

test("知らせの文: 欄の名前を重ねずに並べる。無ければ空", () => {
  assert.equal(conflictNote([]), "");
  assert.equal(
    conflictNote(["blockStart", "blockEnd", "description"]),
    "「時間・説明」は、あなたが書いている間に、別の所で変わりました。書きかけを残しています(保存すると、あなたの書いた内容になります)"
  );
  assert.match(conflictNote(["unknown"]), /^「ほかの欄」は/);
  assert.equal(FIELD_LABELS.assigneeId, FIELD_LABELS.assigneeType, "担当は1つの名前");
});
