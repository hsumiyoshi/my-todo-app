/**
 * 会話の全文(#398)を読み書きできるAI。全文には取引先の話・家族の声・金額も入るので、名指しのAIだけにする。
 * 聞き取り専用のAI(claude-code:voice)と、プライベートAI(claude-code:private)
 */
export const VOICE_AIS: readonly string[] = ["ai:claude-code:voice", "ai:claude-code:private"];

/**
 * 読むだけのAI(#1422)。人間は記録庫の週の報告(#1409)に「会話の中身は見ていいよ」と書いた。
 * 週の報告は事業AIと、その作業用の子(「親の名前-札」と名乗る。#814 の C)が書く。
 * 読めるのは直近 VOICE_READ_DAYS 日に録った会話と、その期間のまとめだけ。要約・まとめ・引き継ぎは書けない
 */
export const VOICE_READERS: readonly string[] = ["ai:claude-code:haruki"];

/** 読むだけのAIが読める日数。日本時間の今日を1日目に数える。週の報告(月曜)で前の週を読み、数日遅れても届く長さ */
export const VOICE_READ_DAYS = 14;

export const NO_VOICE_ACCESS =
  "会話を読めるのは、聞き取りAI(claude-code:voice)・プライベートAI(claude-code:private)と、記録庫の週の報告を書く事業AI(claude-code:haruki と、その作業用の子。読むだけ)です";

export const VOICE_READ_ONLY =
  "事業AI は、聞き取りの会話を読むだけです(voice_search・voice_get・voice_digest_context)。要約・まとめ・引き継ぎを書くのは、聞き取りAIとプライベートAIです";

/** 読み書きできるAI(聞き取りAI・プライベートAI) */
export function canReadVoice(actor: string): boolean {
  return VOICE_AIS.includes(actor);
}

/** 読むだけのAI(事業AIと、その作業用の子) */
export function isVoiceReader(actor: string): boolean {
  return VOICE_READERS.some((name) => actor === name || actor.startsWith(`${name}-`));
}

/** 日本時間の日付(YYYY-MM-DD) */
const jst = (d: Date) => d.toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });

/** 読むだけのAIが読める最初の日(日本時間)。今日を1日目に数えて VOICE_READ_DAYS 日 */
export function voiceReadFrom(now = new Date()): string {
  const today = jst(now);
  return new Date(Date.parse(`${today}T00:00:00Z`) - (VOICE_READ_DAYS - 1) * 86_400_000).toISOString().slice(0, 10);
}

/** 読める日の線を断る文 */
export const voiceTooOld = (from: string) =>
  `事業AI が読めるのは、直近${VOICE_READ_DAYS}日(日本時間の ${from} から)に録った会話と、その期間のまとめだけです`;
