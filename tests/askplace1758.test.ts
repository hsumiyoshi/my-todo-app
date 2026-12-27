/**
 * #1758: 報告と質問の全文と返事を、どこに出すか。
 * 前へ/次へで移った時だけ、スマホの面を開いて始める印と、窓でない所では流れのまま出す決まりを固定する
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReplyDock, { AskRootContext, useAskPlace } from "../components/ReplyDock";
import { backModalState, openModalState, type ModalState } from "../components/taskActions";

const NONE: ModalState = { id: null, queue: [], trail: [] };

test("#1758 前へ/次へで移った時だけ、moved の印が付く", () => {
  const listed = openModalState(NONE, { id: "a", queue: ["a", "b"] });
  assert.equal(listed.moved, undefined, "一覧から開いた時は、説明から見せる");
  const next = openModalState(listed, { id: "b", queue: ["a", "b"], moved: true });
  assert.deepEqual(next, { id: "b", queue: ["a", "b"], trail: [], moved: true });
  const viaRef = openModalState(next, { id: "c", stack: true });
  assert.equal(viaRef.moved, undefined, "文の中の番号から開いた時は、説明から見せる");
  assert.equal(backModalState(viaRef).moved, undefined, "戻った時も、説明から見せる");
});

const Place = () => React.createElement("i", null, useAskPlace());
const inModal = (child: React.ReactNode) => React.createElement(AskRootContext.Provider, { value: { root: null } }, child);
const dock = React.createElement(ReplyDock, {
  openLabel: "選ぶ",
  title: "報告への返事",
  start: "closed",
  sizeKey: 1,
  children: ({ closed }: { closed: boolean }) => React.createElement("b", null, closed ? "畳んだ形" : "全部の形"),
});

test("#1758 窓の外では流れの中に、窓の中では面に出す(幅が分かる前は、1列とみなす)", () => {
  assert.equal(renderToStaticMarkup(React.createElement(Place)), "<i>flow</i>");
  assert.equal(renderToStaticMarkup(inModal(React.createElement(Place))), "<i>sheet</i>");
});

test("#1758 流れの中に出す返事は、畳まず、留める枠も付けない", () => {
  assert.equal(renderToStaticMarkup(dock), "<b>全部の形</b>");
});

test("#1758 窓の中では、留める所ができるまで何も出さない(2か所に出さない)", () => {
  assert.equal(renderToStaticMarkup(inModal(dock)), "");
});
