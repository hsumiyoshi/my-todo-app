/** #390 今日の始めの「仕分ける」: 仕分けた行を書いた文から消す(lib/dailyStart.ts)と、似た登録済みを探す(lib/similarTasks.ts) */
import { test } from "node:test";
import assert from "node:assert/strict";
import { dropDumpLine, dumpLines } from "../lib/dailyStart";
import { searchTasks, similarTasks, titleSimilarity } from "../lib/similarTasks";
import { destinationOf, titleFor } from "../lib/overview";

test("仕分けた1件を消す: 印つきの行も、同じ行の重なりも消し、ほかの行は書いたまま残す", () => {
  const text = "・歯医者の予約\n- 実家に電話\n\n  歯医者の予約  \n確定申告";
  const rest = dropDumpLine(text, "歯医者の予約");
  assert.equal(rest, "- 実家に電話\n\n確定申告");
  assert.deepEqual(dumpLines(rest), ["実家に電話", "確定申告"]);
  assert.equal(dropDumpLine(dropDumpLine(rest, "実家に電話"), "確定申告"), "", "全部仕分けたら空になる");
  assert.equal(dropDumpLine("1.5kgの米を買う", "5kgの米を買う"), "1.5kgの米を買う", "印でない数字は消し方に使わない");
});

test("題名の近さ: 同じ事は近く、違う事は遠い。全角・大文字・空白・記号・タグはそろえて比べる", () => {
  assert.equal(titleSimilarity("散歩", "散歩"), 1);
  assert.equal(titleSimilarity("ＡＢＣ 報告書", "abc報告書"), 1);
  assert.equal(titleSimilarity("歯医者の予約", "歯医者の予約 #health"), 1);
  assert.ok(titleSimilarity("歯医者の予約", "歯医者を予約する") >= 0.4);
  assert.ok(titleSimilarity("確定申告", "確定申告の書類を探す") >= 0.9, "3文字以上を丸ごと含む");
  assert.ok(titleSimilarity("予約", "歯医者の予約") < 0.4, "2文字の言葉だけでは近いとみなさない");
  assert.equal(titleSimilarity("牛乳を買う", "確定申告"), 0);
  assert.equal(titleSimilarity("靴を直す", "靴下を買う"), 0);
  assert.equal(titleSimilarity("", "散歩"), 0);
  assert.equal(titleSimilarity("#tag", "散歩"), 0);
  assert.equal(titleSimilarity("a", "a"), 1);
  assert.equal(titleSimilarity("あい", "いあ"), 0, "並びが違えば2文字の組は重ならない");
});

test("似たタスク: 近い順に3件まで。下限より遠い物は出さない", () => {
  const tasks = ["確定申告の書類を探す", "歯医者を予約する", "牛乳を買う", "確定申告", "確定申告の相談", "確定申告を出す"].map((title, i) => ({ id: String(i), title }));
  assert.deepEqual(
    similarTasks("確定申告", tasks).map((t) => t.title),
    ["確定申告", "確定申告の書類を探す", "確定申告の相談"]
  );
  assert.deepEqual(similarTasks("確定申告", tasks, 5).length, 4);
  assert.deepEqual(similarTasks("歯医者の予約", tasks).map((t) => t.title), ["歯医者を予約する"]);
  assert.deepEqual(similarTasks("散歩に行く", tasks), []);
  assert.deepEqual(similarTasks("予約", [{ title: "歯医者の予約" }]), [], "近さ 0.33 は下限 0.4 に届かない");
});

test("題名で探す: そろえた題名の一部を含む物を、上限まで。空の言葉では何も出さない", () => {
  const tasks = ["確定申告の書類を探す", "ＡＢＣ報告書を出す", "歯医者を予約する #health", "牛乳を買う"].map((title, i) => ({ id: String(i), title }));
  assert.deepEqual(searchTasks("申告", tasks).map((t) => t.title), ["確定申告の書類を探す"]);
  assert.deepEqual(searchTasks("abc", tasks).map((t) => t.title), ["ＡＢＣ報告書を出す"], "全角・大文字をそろえる");
  assert.deepEqual(searchTasks("歯医者 予約", tasks).map((t) => t.title), [], "空白は外して続けて探す");
  assert.deepEqual(searchTasks("歯医者を", tasks).map((t) => t.title), ["歯医者を予約する #health"]);
  assert.deepEqual(searchTasks("health", tasks), [], "タグは題名として探さない");
  assert.deepEqual(searchTasks("  ", tasks), []);
  assert.equal(searchTasks("を", tasks, 2).length, 2);
});

test("入れ先: 計画は子に、【名前】は題名の頭に、プロジェクトはそのプロジェクトに。どこにも無い物は入れ先にしない", () => {
  assert.deepEqual(destinationOf({ key: "parent:abc", title: "引っ越し" }), { title: "引っ越し", parentId: "abc" });
  assert.deepEqual(destinationOf({ key: "label:確定申告", title: "【確定申告】" }), { title: "【確定申告】", titlePrefix: "【確定申告】" });
  assert.deepEqual(destinationOf({ key: "project:仕事:A", title: "仕事:A" }), { title: "仕事:A", project: "仕事:A" }, "名前の中の「:」も残す");
  assert.equal(destinationOf({ key: "none", title: "どこにも入っていない物" }), null);
  const label = destinationOf({ key: "label:確定申告", title: "【確定申告】" });
  assert.equal(titleFor(" 書類を探す ", label), "【確定申告】書類を探す");
  assert.equal(titleFor("【確定申告】書類を探す", label), "【確定申告】書類を探す", "もう付いていれば重ねない");
  assert.equal(titleFor(" 書類を探す ", null), "書類を探す");
  assert.equal(titleFor("書類を探す", { title: "引っ越し", parentId: "abc" }), "書類を探す");
});
