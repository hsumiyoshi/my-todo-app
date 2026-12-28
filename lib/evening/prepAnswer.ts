/**
 * 下ごしらえ(#1759)の答えの形を確かめる。担当の AI が answer_secretary の prep で渡す。
 * 人間は夜に、選ぶだけか、最初の一歩を始めるだけにしたい。文だけの答えは、読んで考える所からになるので受け取らない
 */
import { ValidationError } from "../tasks";
import { hasSecret } from "../clone/chiefRules";
import { PREP_ASK_MAX, PREP_NOTE_MAX, PREP_OPTION_MAX, PREP_REASON_MAX, EVENING_FIRST_MAX, type PrepAnswer } from "./rules";

/** AI に見せる、答え方の1文(start_session の consults に添える) */
export const PREP_HOW =
  `これは下ごしらえの頼みです。人間が夜に15分で決められる形にして、answer_secretary の prep で渡してください。` +
  `決める事が残る物は ask(何を決めるか)と options(2〜3つ)と recommended(勧め)、手を動かせば進む物は first_step(最初の一歩)。` +
  `answer には、分かった事を短く書きます。人間に見せる前に、要る調べ物を済ませてください`;

const one = (v: unknown, label: string, max: number): string => {
  const t = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  if (t.length > max) throw new ValidationError(`${label}は${max}字までです(今 ${t.length}字)`);
  if (hasSecret(t)) throw new ValidationError(`${label}に、パスワード・カード番号・口座番号・鍵を書かないでください`);
  return t;
};

export function parsePrepAnswer(raw: unknown): PrepAnswer {
  const f = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const first = one(f.first_step, "最初の一歩(first_step)", EVENING_FIRST_MAX) || null;
  const ask = one(f.ask, "決める事(ask)", PREP_ASK_MAX);
  if (!ask) {
    if (!first) throw new ValidationError("下ごしらえの答えには、prep に ask と options(決める事と選択肢)か、first_step(最初の一歩)を書いてください");
    return { decision: null, first };
  }
  const options = (Array.isArray(f.options) ? f.options : []).map((o) => {
    const x = (o && typeof o === "object" ? o : { text: o }) as Record<string, unknown>;
    return { text: one(x.text, "選択肢(options)", PREP_OPTION_MAX), note: one(x.note, "選択肢の説明(note)", PREP_NOTE_MAX) };
  });
  if (options.length < 2 || options.length > 3 || options.some((o) => !o.text)) throw new ValidationError("選択肢(options)は、2〜3つ書いてください");
  if (new Set(options.map((o) => o.text)).size < options.length) throw new ValidationError("選択肢(options)に、同じ文があります");
  const want = one(f.recommended, "勧め(recommended)", PREP_OPTION_MAX);
  const at = options.findIndex((o) => o.text === want);
  if (want && at < 0) throw new ValidationError("勧め(recommended)は、選択肢の1つと同じ文で書いてください");
  const reason = one(f.recommended_reason, "勧める訳(recommended_reason)", PREP_REASON_MAX);
  if (want && !reason) throw new ValidationError("勧めには、訳(recommended_reason)を付けてください");
  return { decision: { ask, options, recommended: at < 0 ? null : at, reason: at < 0 ? null : reason }, first };
}

/** 残した JSON を読む。壊れていれば null */
export function readPrepAnswer(stored: string | null): PrepAnswer | null {
  if (!stored) return null;
  try {
    const p = JSON.parse(stored) as PrepAnswer;
    return p.decision || p.first ? p : null;
  } catch {
    return null;
  }
}
