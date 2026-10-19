/**
 * #278: AIの番・完了のやりとりは、人間の最後の発言の後のAIの発言を全部出す。
 * 最後の1件だけを出していたので、#269 で人間の問いへの答え(3通目)が、後の途中報告の陰に隠れた
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { compactMessages } from "../components/feedMessages";

const m = (actor: string, at: string, text: string) => ({ actor, at, text });
const AI = "ai:claude-code:haruki";

test("人間の最後の発言の後のAIの発言は、全部出す(#269 の形)", () => {
  const msgs = [
    m("human", "2026-10-19T01:12:48Z", "検証してみて"),
    m(AI, "2026-10-19T01:29:13Z", "受け取りました"),
    m(AI, "2026-10-19T01:34:17Z", "事前登録"),
    m(AI, "2026-10-19T01:39:13Z", "【回答】自前のパソコンがおすすめ"),
    m(AI, "2026-10-19T02:41:40Z", "【途中報告】"),
  ];
  assert.deepEqual(
    compactMessages(msgs, "2026-10-19T01:12:48Z").map((x) => x.text),
    ["受け取りました", "事前登録", "【回答】自前のパソコンがおすすめ", "【途中報告】"]
  );
});

test("人間の後のAIの発言が1件以下なら、今までどおり最後の1件だけを出す", () => {
  const one = [m(AI, "2026-10-18T01:00:00Z", "前の発言"), m("human", "2026-10-18T02:00:00Z", "どう?"), m(AI, "2026-10-18T03:00:00Z", "返事")];
  assert.deepEqual(compactMessages(one, "2026-10-18T02:00:00Z").map((x) => x.text), ["返事"]);
  const none = [m(AI, "2026-10-18T01:00:00Z", "AIだけ"), m(AI, "2026-10-18T02:00:00Z", "AIだけ2")];
  assert.deepEqual(compactMessages(none, null).map((x) => x.text), ["AIだけ2"], "人間が書いていなければ最後の1件");
  const human = [m(AI, "2026-10-18T01:00:00Z", "質問"), m("human", "2026-10-18T02:00:00Z", "人間が最後")];
  assert.deepEqual(compactMessages(human, "2026-10-18T02:00:00Z").map((x) => x.text), ["人間が最後"]);
});
