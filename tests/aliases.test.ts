/**
 * AIの呼び名(事業AI など)の既定・付け替え・外し方と、画面・通知に出す名前を固定する
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { aiDisplayName, getAiAliases, setAiAlias } from "../lib/aliases";
import { knownAiSessions } from "../lib/tasks";

test("既定の呼び名があり、付け替えと外し方(空文字)ができる", () => {
  assert.equal(getAiAliases()["claude-code:haruki"], "事業AI");
  assert.equal(getAiAliases()["claude-code:app-dev"], "開発AI");
  setAiAlias("claude-code:haruki", "会社のAI");
  assert.equal(getAiAliases()["claude-code:haruki"], "会社のAI");
  setAiAlias("claude-code:haruki", "");
  assert.equal(getAiAliases()["claude-code:haruki"], undefined, "空文字なら既定も出さない");
  setAiAlias("claude-code:newbie", "  調査AI ");
  assert.equal(getAiAliases()["claude-code:newbie"], "調査AI");
  assert.throws(() => setAiAlias("claude-code:x", "あ".repeat(21)), /20文字/);
  setAiAlias("claude-code:haruki", "事業AI");
});

test("呼び名に AI が無ければ前に付け、呼び名が無ければセッション名で出す", () => {
  assert.equal(aiDisplayName("claude-code:haruki", { "claude-code:haruki": "事業AI" }), "事業AI");
  assert.equal(aiDisplayName("claude-code:haruki", { "claude-code:haruki": "はるき" }), "AI はるき");
  assert.equal(aiDisplayName("claude-code:haruki", {}), "AI haruki");
});

test("展開されなかった名乗り(${USER})は担当の候補に出さない", async () => {
  const { createTask } = await import("../lib/tasks");
  createTask({ title: "名乗りの壊れたセッション" }, "ai:claude-code:${USER}");
  createTask({ title: "まともなセッション" }, "ai:claude-code:aliasok");
  const ids = knownAiSessions().map((s) => s.id);
  assert.ok(ids.includes("claude-code:aliasok"));
  assert.ok(!ids.some((id) => id.includes("${")));
});
