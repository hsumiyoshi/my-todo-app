import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

// 端末の置き場の代わり
class Store {
  map = new Map<string, string>();
  getItem(k: string) { return this.map.get(k) ?? null; }
  setItem(k: string, v: string) { this.map.set(k, String(v)); }
  removeItem(k: string) { this.map.delete(k); }
}
const g = globalThis as unknown as { localStorage: Store; sessionStorage: Store };
beforeEach(() => {
  g.localStorage = new Store();
  g.sessionStorage = new Store();
  for (const id of ["a", "b"]) releaseReply(id);
});
import { dropReply, HOLD_MS, keepReply, readKept, releaseReply, resendIn, settled, tabId, type KeptReply } from "../components/heldReply";

const kept = (taskId: string, at: number, over: Partial<KeptReply> = {}): KeptReply => ({
  taskId, seq: 12, label: "1ア", body: { action: "reject", picks: [{ opt: 0 }], note: "", reportedAt: "2026-12-27T00:00:00.000Z" }, at, tab: "t1", ...over,
});

test("#1625 押した返事を控え、届いたら捨てる", () => {
  keepReply(kept("a", 1000));
  keepReply(kept("b", 1100));
  assert.deepEqual(readKept().map((k) => k.taskId), ["a", "b"]);
  dropReply("a", 1000);
  assert.deepEqual(readKept().map((k) => k.taskId), ["b"]);
  dropReply("b", 1100);
  assert.equal(g.localStorage.getItem("todo:held-replies"), null, "空になったら、置き場ごと消す");
});

test("#1625 同じタスクで押し直すと置き換える。前の返事の後始末で、新しい控えを消さない", () => {
  keepReply(kept("a", 1000));
  keepReply(kept("a", 9000, { label: "1イ" }));
  assert.deepEqual(readKept().map((k) => k.label), ["1イ"]);
  dropReply("a", 1000);
  assert.deepEqual(readKept().map((k) => k.at), [9000]);
});

test("#1625 このページが自分で送る返事は、送り直さない", () => {
  const k = kept("a", 1000);
  keepReply(k);
  assert.equal(resendIn(k, 999_999, "t1"), null);
  releaseReply("a");
  assert.equal(resendIn(k, 999_999, "t1"), 0);
});

test("#1625 同じタブの次のページは、すぐ送り直す。別のタブで押した物は、そのタブが送り終えるのを待つ", () => {
  const k = kept("a", 10_000);
  assert.equal(resendIn(k, 10_500, "t1"), 0);
  assert.equal(resendIn(k, 10_500, "t2"), HOLD_MS + 3_000 - 500);
  assert.equal(resendIn(k, 10_000 + HOLD_MS + 3_000, "t2"), 0);
  // 印を作れない端末は、別のタブと同じに待つ(空どうしを「同じタブ」と数えない)
  assert.equal(resendIn({ ...k, tab: "" }, 10_500, ""), HOLD_MS + 3_000 - 500);
});

test("#1625 届いた時と断られた時は控えを捨て、ログイン切れとサーバーの失敗では残す", () => {
  for (const s of [200, 400, 403, 404]) assert.equal(settled(s), true, String(s));
  for (const s of [401, 408, 429, 500, 502, 503]) assert.equal(settled(s), false, String(s));
});

test("#1625 壊れた控えと、使えない置き場で止まらない", () => {
  g.localStorage.setItem("todo:held-replies", "{");
  assert.deepEqual(readKept(), []);
  g.localStorage.setItem("todo:held-replies", JSON.stringify([null, { taskId: "a" }, { taskId: "a", at: 1, body: { action: "approve" } }]));
  assert.deepEqual(readKept(), [], "「続けて依頼する」の形でない物は、送らない");
  const broken = { getItem() { throw new Error("no"); }, setItem() { throw new Error("no"); }, removeItem() { throw new Error("no"); } } as unknown as Store;
  g.localStorage = broken;
  g.sessionStorage = broken;
  keepReply(kept("a", 1));
  dropReply("a", 1);
  assert.deepEqual(readKept(), []);
  assert.equal(tabId(), "");
});

test("#1625 タブの印は、読み直しても同じ", () => {
  const first = tabId();
  assert.ok(first);
  assert.equal(tabId(), first);
});
