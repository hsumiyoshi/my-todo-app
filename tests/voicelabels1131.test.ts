/**
 * #1131 の続き(12/6)。聞き取りの見出しと話し手の札(components/voiceLabels.ts)。
 * 人間は Omi の本体で1日録音し、「声が識別できてない感じ」「見出しが英語になる」と書いた
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { aiSummaryFirst, categoryLabel, hasJapanese, headline, noUserVoice, speakerLabel } from "../components/voiceLabels";

test("日本語の文字: ひらがな・カタカナ・漢字のどれかがあれば日本語。英数字だけ・空は日本語でない", () => {
  assert.equal(hasJapanese("明日の段取り"), true);
  assert.equal(hasJapanese("カフェ"), true);
  assert.equal(hasJapanese("あ"), true);
  assert.equal(hasJapanese("Planning Tomorrow 2026"), false);
  assert.equal(hasJapanese(""), false);
  assert.equal(hasJapanese(null), false);
});

test("見出し: Omi の題名が日本語ならそれ。英語なら聞き取りAIの題名を先に(絵文字は残す)。無ければ英語の題名・文の頭", () => {
  assert.equal(headline({ title: "遠足の持ち物", emoji: "🎒" }, "AIの題名", "文の頭"), "🎒 遠足の持ち物");
  assert.equal(headline({ title: "Planning Tomorrow", emoji: "🗓️" }, "明日の段取りの相談", "文の頭"), "🗓️ 明日の段取りの相談");
  assert.equal(headline({ title: "Planning Tomorrow", emoji: null }, "明日の段取りの相談", null), "明日の段取りの相談");
  assert.equal(headline({ title: "Planning Tomorrow", emoji: "🗓️" }, null, "文の頭"), "🗓️ Planning Tomorrow", "聞き取りAIがまだ要約していない");
  assert.equal(headline(undefined, "下書きの題名", "文の頭"), "下書きの題名");
  assert.equal(headline(undefined, null, "文の頭"), "文の頭");
  assert.equal(headline({ title: null, emoji: "🗓️" }, null, ""), "(題名なし)");
});

test("要約の順: Omi の要約が英語で、聞き取りAIの要約がある時だけ、聞き取りAIの要約を先に出す", () => {
  assert.equal(aiSummaryFirst("They discussed tomorrow's plan.", "明日の朝に資料を作る"), true);
  assert.equal(aiSummaryFirst(null, "明日の朝に資料を作る"), true, "Omi の要約が無い");
  assert.equal(aiSummaryFirst("明日の予定を話した", "明日の朝に資料を作る"), false, "Omi の要約が日本語");
  assert.equal(aiSummaryFirst("They discussed tomorrow's plan.", null), false, "聞き取りAIがまだ要約していない");
});

test("分類: 知っている英語の分類は日本語にする。大文字でも読む。知らない英語は出さない。日本語はそのまま", () => {
  assert.equal(categoryLabel("business"), "仕事");
  assert.equal(categoryLabel("work"), "仕事");
  assert.equal(categoryLabel("Personal"), "私事");
  assert.equal(categoryLabel("other"), "その他");
  assert.equal(categoryLabel("unknown-thing"), null);
  assert.equal(categoryLabel("toString"), null, "決まりの表の外の名前は受けない");
  // 小文字に直してから引くので、小文字のままの名前で、表の元の働き(constructor)を突く
  assert.equal(categoryLabel("constructor"), null, "表の元の働きの名前も受けない");
  assert.equal(categoryLabel("家族"), "家族");
  assert.equal(categoryLabel(null), null);
  assert.equal(categoryLabel(""), null);
});

test("話し手: 本人の印がある会話は「自分」と「相手(番号)」。1つも無い会話は「話し手(番号)」。名前は名前で出す", () => {
  const withUser = [
    { speaker: "SPEAKER_00", isUser: true },
    { speaker: "SPEAKER_01", isUser: false },
  ];
  const noUser = [
    { speaker: "SPEAKER_00", isUser: false },
    { speaker: "Speaker 1", isUser: false },
    { speaker: "田中さん", isUser: false },
    { speaker: null, isUser: false },
  ];
  assert.equal(noUserVoice(withUser), false);
  assert.equal(noUserVoice(noUser), true);
  assert.equal(noUserVoice([]), false, "全文が無い時は案内しない");
  assert.deepEqual(withUser.map((s) => speakerLabel(s, true)), ["自分", "相手(1)"]);
  assert.deepEqual(noUser.map((s) => speakerLabel(s, false)), ["話し手(0)", "話し手(1)", "田中さん", "話し手"]);
  assert.equal(speakerLabel({ speaker: null, isUser: false }, true), "相手");
});
