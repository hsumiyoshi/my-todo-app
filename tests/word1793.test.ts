/**
 * #1793: 計画の中の1件を「段」と書かない。
 * 人間は「残り2段」を読んで、タスク1件の事か、もっと大きなまとまりの事か迷った。
 * 画面の文は「タスク」で書く。AI の報告と質問は、アプリが確かめて、書き直させる
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { POST as mcpRoute } from "../app/api/mcp/route";
import { decisionProblems, reportProblems, stepWordProblems } from "../lib/reportRules";
import { createTask, getTask } from "../lib/tasks";

process.env.API_TOKEN = "sk-1793";
const DEV = "claude-code:app-dev";
const mcp = async (name: string, args: Record<string, unknown>): Promise<string> => {
  const res = await mcpRoute(
    new NextRequest("http://localhost/api/mcp", {
      method: "POST",
      headers: { authorization: "Bearer sk-1793", "x-actor-id": DEV, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    })
  );
  return res.text();
};

test("タスク1件の意味の「段」と、「段1・段2」を見つける", () => {
  for (const t of [
    "棚の計画は、残り2段です",
    "残りの3段を進めます",
    "全5段のうち、2段が済みました",
    "3段のうち1段が済み",
    "次の段は、板を買う事です",
    "今週の段が1つあります",
    "止まっている段は、ありません",
    "段が4つある計画です",
    "段1を作りました",
    "続けて、段2に進みます",
    "残り2段です", // 全角の数字も同じ
  ]) assert.equal(stepWordProblems(t).length, 1, t);
  assert.match(stepWordProblems("棚の計画は、残り2段です")[0], /^「残り2段」の「段」は.*「残りのタスク2件」/);
});

test("ふつうの言葉の「段」と、題名や言葉の引用は、断らない", () => {
  for (const t of [
    "残りのタスク2件です",
    "次の段階に進みます",
    "前の段落を直しました",
    "本棚の2段目に置きます",
    "階段1階分を上ります",
    "段取りを3つ書きました",
    "値段が3つあります",
    "手段1つで足ります",
    "2段階認証を入れます",
    "普段の道を歩きます",
    "「【棚】段1 板を買う」を進めました",
    "`段1` という札を外しました",
    "段差が2つあります",
  ]) assert.deepEqual(stepWordProblems(t), [], t);
});

test("報告・決める事・質問の、どれで書いても断る。直せば通る", async () => {
  const good = "## 何の話か\n棚の計画です。残りのタスクは2件です。\n\n## あなたの分は、ありません";
  assert.deepEqual(reportProblems(good), []);
  assert.equal(reportProblems(good.replace("残りのタスクは2件", "残り2段")).length, 1);

  const d = { ask: "どちらを先にするか", options: ["板を買う", "色を決める"], pick: null, why: null, background: "同じ日に2つはできないため", undecided: "棚が1月に間に合わない" };
  assert.deepEqual(decisionProblems([d]), []);
  for (const over of [{ ask: "次の段を、どちらにするか" }, { options: ["段1から進める", "色を決める"] }, { background: "残り2段のため" }, { undecided: "次の段が止まる" }]) {
    assert.match(decisionProblems([{ ...d, ...over }]).join(), /^decisions の1つ目「.*「タスク」と書いてください/, JSON.stringify(over));
  }

  const t = createTask({ title: "W1793 棚の板を選ぶ", status: "todo", assigneeType: "ai", assigneeId: DEV }, "human");
  const ask = { task_id: t.id, question: "棚の板を、どちらにしますか。", options: ["明るい色", "暗い色"], purpose: "部屋を片付けるため" };
  for (const over of [{ question: "残り2段です。どちらにしますか。" }, { options: ["段1から", "暗い色"] }, { recommended: "明るい色", recommended_reason: "次の段が早く済むため" }]) {
    assert.match(await mcp("ask_human", { ...ask, ...over }), /質問を受け付けませんでした.*「タスク」と書いてください/, JSON.stringify(over));
    assert.equal(getTask(t.id)!.status, "todo", "断った質問は、残さない");
  }
  assert.doesNotMatch(await mcp("ask_human", ask), /受け付けませんでした/);
  assert.equal(getTask(t.id)!.status, "waiting");
});

/** 画面と、AI が読む説明の文に、「段」が残っていないか。コメントは見ない */
test("画面の文と AI の道具の説明に、タスク1件の意味の「段」が無い", () => {
  const files: string[] = [];
  const walk = (d: string) => {
    for (const f of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, f.name);
      if (f.isDirectory()) walk(p);
      else if (/\.tsx?$/.test(f.name)) files.push(p);
    }
  };
  ["app", "components", "lib"].forEach(walk);
  // 決まりそのもの(断る言葉を並べている)と、データベースの表の説明は除く
  const skip = new Set(["lib/reportRules.ts", "lib/db.ts"]);
  const left: string[] = [];
  for (const f of files.filter((x) => !skip.has(x))) {
    const src = fs
      .readFileSync(f, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
      .replace(/(^|\s)\/\/[^\n]*/g, "$1");
    src.split("\n").forEach((l, i) => {
      if (/(?<![階手普値一-龠])段(?![階落取差])/u.test(l.replace(/手段|階段|普段|値段|格段|特段/g, ""))) left.push(`${f}:${i + 1} ${l.trim().slice(0, 120)}`);
    });
  }
  assert.deepEqual(left, []);
});
