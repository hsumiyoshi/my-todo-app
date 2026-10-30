/**
 * 会話の全文(#398)を読めるAI。全文には取引先の話・家族の声・金額も入るので、名指しのAIだけにする。
 * 聞き取り専用のAI(claude-code:voice)と、プライベートAI(claude-code:private)
 */
export const VOICE_AIS: readonly string[] = ["ai:claude-code:voice", "ai:claude-code:private"];

export const NO_VOICE_ACCESS = "会話の全文は、聞き取りAI(claude-code:voice)とプライベートAI(claude-code:private)だけが読めます";

export function canReadVoice(actor: string): boolean {
  return VOICE_AIS.includes(actor);
}
