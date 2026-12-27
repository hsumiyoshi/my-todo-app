/**
 * #633: 文の中のタスクの番号(#616)を、押せばそのタスクが開くリンクにする。
 * AIの説明・コメント・質問は番号で他のタスクを指すが、番号は文字のままで、開くには一覧で探すしかなかった
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { createTask } from "../lib/tasks";
import { isTaskRefAt, splitTaskRefs } from "../lib/taskRefs";
import { GET as refGet } from "../app/api/tasks/ref/route";
import CommentBody, { TextWithTaskRefs } from "../components/CommentBody";
import { backModalState, MODAL_TRAIL_MAX, openModalState, type ModalState } from "../components/taskActions";

const seqs = (text: string) => splitTaskRefs(text).flatMap((p) => (p.seq === null ? [] : [p.seq]));

test("番号を見つける: 日本語の文の中・かっこの中・文の頭の番号を拾う", () => {
  assert.deepEqual(seqs("本線はEAです(タスク#616 → #617 → #618)。"), [616, 617, 618]);
  assert.deepEqual(seqs("#5 は #22 が終わるまで着手できない"), [5, 22]);
  assert.deepEqual(seqs("タスク#603も、同じ形で訊きます。(#286)"), [603, 286]);
  assert.deepEqual(seqs("番号の無い文"), []);
  const text = "タスク#616 → #617 を見てください";
  assert.equal(splitTaskRefs(text).map((p) => p.text).join(""), text, "つなぐと元の文に戻る");
  assert.deepEqual(splitTaskRefs("#7"), [{ seq: 7, text: "#7" }]);
});

test("番号を見つける: タスクの番号でない「#数字」は拾わない", () => {
  assert.deepEqual(seqs("## 決めること"), [], "見出し");
  assert.deepEqual(seqs("色は #123456 にする"), [], "6桁は色の指定");
  assert.deepEqual(seqs("#12a と #3rd"), [], "後ろに英数字が続く");
  assert.deepEqual(seqs("https://example.com/page#12 を開く"), [], "URL の続き");
  assert.deepEqual(seqs("&#123; と a#4"), [], "文字の参照・英数字の続き");
  assert.deepEqual(seqs("PR #129 をマージした。PR#130 と pull/131、プルリク #132 も"), [], "GitHub の PR の番号");
  assert.deepEqual(seqs("PR #129 の後で、タスク #130 を進める"), [130], "PR の番号の後のタスクは拾う");
  assert.equal(isTaskRefAt("x #9", 2), true);
  assert.equal(isTaskRefAt("##9", 1), false);
});

test("受け口: 番号から ID を引く。無い番号・番号でない物・鍵の無い要求は断る", async () => {
  const t = createTask({ title: "引かれるタスク", status: "todo" }, "human");
  process.env.API_TOKEN = "refs-633-route";
  process.env.APP_PASSWORD = "pw-633";
  try {
    const get = (q: string, key = true) =>
      refGet(new NextRequest(`http://localhost/api/tasks/ref${q}`, { headers: key ? { authorization: "Bearer refs-633-route" } : {} }));
    const ok = await get(`?n=${t.seq}`);
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { id: t.id, seq: t.seq }, "返すのは ID と番号だけ(題名や中身は返さない)");
    assert.equal((await get("?n=99999")).status, 404);
    for (const bad of ["", "?n=", "?n=abc", `?n=%23${t.seq}`, `?n=${t.id}`, "?n=-1"]) assert.equal((await get(bad)).status, 400, bad);
    assert.equal((await get(`?n=${t.seq}`, false)).status, 401);
  } finally {
    delete process.env.API_TOKEN;
    delete process.env.APP_PASSWORD;
  }
});

test("表示: 説明・コメントの中の番号がボタンになる。太字の中・表の中・箇条書きの中も", () => {
  const html = renderToStaticMarkup(
    React.createElement(CommentBody, {
      text: "本線は **タスク#616** です。次は #617。\n- 予備は #602\n\n| 段 | 番号 |\n|---|---|\n| 1 | #618 |\n\n`#999` と PR #129 と ## は番号にしない\n\n```\n#777\n```",
    })
  );
  const linked = [...html.matchAll(/<span[^>]*class="task-ref"[^>]*>#(\d+)<\/span>/g)].map((m) => Number(m[1]));
  assert.deepEqual(linked, [616, 617, 602, 618]);
  assert.match(html, /<strong>タスク<span[^>]*class="task-ref"/, "太字の中の番号");
  assert.match(html, /<\/strong> です。次は <span role="button"/, "太字の後ろの文も、順のまま出る(太字の中を読んだ後に、外側の読みが狂わない)");
  assert.match(html, /<code>#999<\/code>/);
  assert.match(html, /PR #129 と ## は番号にしない/);
  assert.match(html, /aria-label="タスク #616の中身を見る"/);
});

test("表示: 飾りの無い文(質問の文)は、番号だけをボタンにして、ほかはそのまま出す", () => {
  const html = renderToStaticMarkup(React.createElement(TextWithTaskRefs, { text: "タスク#603 も **同じ形** で訊きます\n- 2行目 #5" }));
  assert.equal(html.replace(/<span role="button"[^>]*>(#\d+)<\/span>/g, "[$1]"), "タスク[#603] も **同じ形** で訊きます\n- 2行目 [#5]");
});

test("戻る: 番号から開くと、元のタスクを覚える。ふつうに開き直すと、覚えを消す", () => {
  const closed: ModalState = { id: null, queue: [], trail: [] };
  const a = openModalState(closed, { id: "a", queue: ["a", "b"] });
  assert.deepEqual(a, { id: "a", queue: ["a", "b"], trail: [] });
  const x = openModalState(a, { id: "x", stack: true });
  assert.deepEqual(x, { id: "x", queue: ["a", "b"], trail: ["a"] }, "並びは保ち、元のタスクを積む");
  const y = openModalState(x, { id: "y", stack: true });
  assert.deepEqual(y.trail, ["a", "x"]);
  assert.equal(openModalState(y, { id: "y", stack: true }), y, "今開いているタスクの番号を押しても、何も変えない");
  assert.deepEqual(backModalState(y), { id: "x", queue: ["a", "b"], trail: ["a"] });
  assert.deepEqual(backModalState(backModalState(y)), a);
  assert.equal(backModalState(a), a, "帰る先が無ければ、そのまま");
  // 次へ(ふつうに開く)で移ったら、戻る先は消える
  assert.deepEqual(openModalState(y, { id: "b", queue: ["a", "b"] }), { id: "b", queue: ["a", "b"], trail: [] });
  // 何も開いていない所で番号を押した時は、積まない
  assert.deepEqual(openModalState(closed, { id: "x", stack: true }), { id: "x", queue: [], trail: [] });
  // 並びを渡さずに開いたら、前の並びを残さない
  assert.deepEqual(openModalState(a, { id: "z" }), { id: "z", queue: [], trail: [] });
});

test("戻る: 覚える深さに上限がある", () => {
  let s: ModalState = { id: "t0", queue: [], trail: [] };
  for (let i = 1; i <= MODAL_TRAIL_MAX + 5; i++) s = openModalState(s, { id: `t${i}`, stack: true });
  assert.equal(s.trail.length, MODAL_TRAIL_MAX);
  assert.equal(s.trail[s.trail.length - 1], `t${MODAL_TRAIL_MAX + 4}`, "新しい方を残す");
});
