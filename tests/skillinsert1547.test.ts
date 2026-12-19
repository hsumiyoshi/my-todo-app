/**
 * 頼みのボタン(#1547)。押すと、書く欄の頭に頼みの名前を入れて止まる(すぐには送らない。質問679 の「いつも欄に入れる」)。
 * 名前と貼った中身は1回の発言で届き、受付は名前で頼みを呼んだと見て、名前の後ろを中身として受け取る
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { startsWithSkill, textWithSkill } from "../lib/chat/skillInsert";
import { addSkill, calledSkill, listSkills } from "../lib/chat/skills";

const NAMES = ["夜の部", "モンテのコメント"];

test("欄が空なら、名前と改行を入れる(空白だけの欄も空と見る)", () => {
  assert.equal(textWithSkill("", "モンテのコメント", NAMES), "モンテのコメント\n");
  assert.equal(textWithSkill("  \n ", "夜の部", NAMES), "夜の部\n");
});

test("書きかけがあれば、その前に名前と改行を足す(先に貼ってから押しても1回の発言になる)", () => {
  assert.equal(textWithSkill("よくできました。次は九九", "モンテのコメント", NAMES), "モンテのコメント\nよくできました。次は九九");
  // 頭の空白は落とす(名前を頭に置くため)。後ろはそのまま
  assert.equal(textWithSkill("\n  先生の話\n", "モンテのコメント", NAMES), "モンテのコメント\n先生の話\n");
});

test("既にその名前で始まっていれば、そのまま(二度押しで重ねない)", () => {
  for (const t of ["夜の部", "夜の部\n", "夜の部 今日は早め", "夜の部、短めに"]) assert.equal(textWithSkill(t, "夜の部", NAMES), t);
  // 名前の続きが言葉の物(「夜の部屋」)は、同じ名前とは見ない
  assert.equal(textWithSkill("夜の部屋を片付ける", "夜の部", NAMES), "夜の部\n夜の部屋を片付ける");
  assert.equal(startsWithSkill("夜の部屋", "夜の部"), false);
  assert.equal(startsWithSkill("夜の部", "夜の部"), true);
  assert.equal(startsWithSkill("夜の部!", "夜の部"), true);
  assert.equal(startsWithSkill("夜", "夜の部"), false);
  // 名前が空なら、何にも始まらない(空の欄・空白で始まる欄でも)
  assert.equal(startsWithSkill("夜の部", ""), false);
  assert.equal(startsWithSkill("", ""), false);
  assert.equal(startsWithSkill(" あ", ""), false);
});

test("欄が別の頼みの名前だけなら、押した方に入れ替える。別の名前の後ろに書いてあれば、入れ替えずに前に足す", () => {
  assert.equal(textWithSkill("夜の部\n", "モンテのコメント", NAMES), "モンテのコメント\n");
  assert.equal(textWithSkill("夜の部", "モンテのコメント", NAMES), "モンテのコメント\n");
  // 登録に無い言葉だけなら、書きかけとして残す
  assert.equal(textWithSkill("朝の部", "モンテのコメント", NAMES), "モンテのコメント\n朝の部");
  // 名前の一覧を渡さない時は、入れ替えない
  assert.equal(textWithSkill("夜の部", "モンテのコメント"), "モンテのコメント\n夜の部");
});

test("名前と貼った中身を1回で送ると、受付は頼みを呼んだと見て、名前の後ろを中身として受け取る", () => {
  getDb().run(sql`DELETE FROM chat_skills`);
  addSkill({ name: "モンテのコメント", steps: "先生のコメントを、家での声かけに直す" });
  const sent = textWithSkill("", "モンテのコメント", NAMES) + "よくできました。次は九九です";
  const hit = calledSkill(sent.trim(), listSkills());
  assert.equal(hit?.skill.name, "モンテのコメント");
  assert.equal(hit?.rest, "よくできました。次は九九です");
});
