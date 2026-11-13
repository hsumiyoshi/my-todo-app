/**
 * 手順の欄の決まり(#666)。
 * 人間(Haruki)は、AI が作って自分に渡したタスクを開いても、何をすればよいかを見分けにくかった
 * (「タスク詳細に具体的な手順が書かれず分かりづらい場合が多々ある」)。
 * 2026年11月13日に数えた。AI が作って人間に渡した、終わっていないタスクは61件。番号つきの手順が有る物は15件。
 * 46件は、背景・決まり・やる事を、1つの箇条書きか文に混ぜていた。
 * 人間は「具体的な手順という欄を新設して、AIに記入を強制する」案を選んだ。
 *
 * AI が人間の担当のタスクを作る時は、手順(steps)を必ず書く。足りなければ、create_task / update_task が受け付けない。
 * 機械で確かめられるのは、有るか・数・長さだけ。分かりやすいかは確かめられないので、
 * 書き方は、道具の説明に、良い例と悪い例で載せる。画面とテストからも読むので、ほかの物に頼らない
 */

/** 手順の行の数の上限。これより長い仕事は、タスクを分けるか、まとまりごとに1行にする */
export const STEPS_MAX = 7;
/** 1行の字数の上限。1行に1つの動作だけを書けば、収まる長さ */
export const STEP_MAX_CHARS = 60;
/** 画面と道具の説明で使う、欄の呼び名 */
export const STEPS_LABEL = "手順";

/** 書き方の決まり(機械では確かめない。道具の説明と作業指示書に載せる) */
export const STEP_RULES: string[] = [
  "1行に、1つの動作を書く。「どこで・何を押すか、何を打つか」まで書く",
  "最初の行は、5分で始められる動作にする",
  "背景・決まり・経緯は、手順に書かない(説明に書く)",
  "1つの動作で済むタスクは、1行でよい。考える仕事は、最初の一歩を書く(例: 候補を3つ書き出す)",
];
/** 良い例(動作と場所が分かる) */
export const STEP_GOOD: string[] = ["A社のサイトを開き、「見本を頼む」を押す", "届け先を入れて、「送る」を押す"];
/** 悪い例(何をすればよいかが分からない) */
export const STEP_BAD: string[] = ["検討する", "対応する", "いい感じに進める"];

/** create_task / update_task の説明に足す文(1段落) */
export const STEP_RULES_BRIEF =
  `【${STEPS_LABEL}の欄(人間が決めた。#666)】AI が人間の担当(assigneeType を付けないか human)のタスクを作る時は、steps に${STEPS_LABEL}を必ず書く。` +
  `無いと受け付けない(書いて、もう一度呼ぶ)。${STEPS_LABEL}は、人間の画面で、題名のすぐ下に番号つきで出る。` +
  `形: 1行以上・${STEPS_MAX}行まで・1行は${STEP_MAX_CHARS}字まで。頭の番号は付けない(画面が振る)。` +
  `書き方: ${STEP_RULES.map((r, i) => `(${i + 1}) ${r}`).join(" ")}` +
  ` 良い例: ${STEP_GOOD.map((s) => `「${s}」`).join("")} 悪い例: ${STEP_BAD.map((s) => `「${s}」`).join("")}。` +
  `前に作った、${STEPS_LABEL}の無いタスクは、説明を直す時に${STEPS_LABEL}も足す。AI の担当のタスクには、要らない`;

/** steps の欄の説明(道具の引数) */
export const STEPS_FIELD_HINT =
  `${STEPS_LABEL}。人間がやる動作を、やる順に1行ずつ(配列の1要素が1行)。${STEPS_MAX}行まで・1行は${STEP_MAX_CHARS}字まで。頭の番号は付けない。` +
  `AI が人間の担当のタスクを作る時は必ず書く(#666)。空の配列で消す`;

// 頭の番号や記号。画面が番号を振るので、AI が「1. 」と書いて来ても落とす。
// 数字の後ろに数字が続く物(「3.5時間」「3、4日」)は、中身なので落とさない
const LEAD = /^\s*(?:\d{1,2}\s*[.．)）、:：]\s*(?=\D)|[①-⑳]\s*|[-・*•]\s+)/;

/**
 * 手順を、保存する形に整える。配列でない物は空にする。
 * 行の中の改行は空白にし、前後の空白と、頭の番号・記号を落とす。空の行は捨てる
 */
export function normalizeSteps(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((s) => String(s ?? "").replace(/\s*\n+\s*/g, " ").replace(LEAD, "").trim())
    .filter((s) => s !== "");
}

/** 字数は、見た目の字で数える(絵文字や、あまり使わない漢字を2字に数えない) */
const chars = (s: string) => [...s].length;

/**
 * 手順の形で、機械で確かめられる所を見る。足りない所を、直し方つきで返す(無ければ [])。
 * 整えた後(normalizeSteps)の手順を渡す
 */
export function stepProblems(steps: string[]): string[] {
  const out: string[] = [];
  if (steps.length === 0) {
    out.push(`${STEPS_LABEL}が有りません。steps に、人間がやる動作を、やる順に1行ずつ書いてください(1つの動作で済むタスクは、1行でよい)`);
    return out;
  }
  if (steps.length > STEPS_MAX) {
    out.push(`${STEPS_LABEL}が${steps.length}行あります。${STEPS_MAX}行までにしてください。長い仕事は、タスクを分けるか、まとまりごとに1行にしてください`);
  }
  steps.forEach((s, i) => {
    if (chars(s) > STEP_MAX_CHARS) {
      out.push(`${i + 1}行目が長すぎます(${chars(s)}字)。1行は${STEP_MAX_CHARS}字までです。1行に1つの動作だけを書き、背景や決まりは説明に書いてください`);
    }
  });
  return out;
}

/** 手順が要るタスクか。AI が作った物で、担当が人間の物 */
export function stepsRequired(task: { createdBy: string; assigneeType: string }): boolean {
  return task.createdBy.startsWith("ai:") && task.assigneeType === "human";
}

/**
 * AI がタスクを作る時の確かめ。受け付けない理由を返す(無ければ [])。
 * steps は、整える前の入力
 */
export function createStepProblems(input: { actor: string; assigneeType: string | null | undefined; steps: unknown }): string[] {
  if (!input.actor.startsWith("ai:")) return [];
  const steps = normalizeSteps(input.steps);
  const required = stepsRequired({ createdBy: input.actor, assigneeType: input.assigneeType ?? "human" });
  // 要らないタスク(AI の担当)に書いた時も、形は確かめる(後で人間に渡した時に、そのまま画面に出るため)
  if (!required) return steps.length ? stepProblems(steps) : [];
  return stepProblems(steps);
}

/**
 * AI がタスクを直す時の確かめ。受け付けない理由を返す(無ければ [])。
 * - 手順を書いて来た時は、形を確かめる。要るタスクの手順を、空にはさせない
 * - 手順の無いまま、要るタスクの説明を直す時・人間に渡す時は、手順も書かせる(前に作った物は、直す時に足す)
 * - 日付や置き場だけを直す時は、何も求めない(手順の無い前のタスクが、動かせなくなるため)
 */
export function updateStepProblems(input: {
  actor: string;
  existing: { createdBy: string; assigneeType: string; steps: string[] };
  patch: { steps?: unknown; description?: unknown; assigneeType?: string | null };
}): string[] {
  const { actor, existing, patch } = input;
  if (!actor.startsWith("ai:")) return [];
  const nextAssignee = patch.assigneeType ?? existing.assigneeType;
  const required = stepsRequired({ createdBy: existing.createdBy, assigneeType: nextAssignee });
  if (patch.steps !== undefined) {
    const steps = normalizeSteps(patch.steps);
    if (steps.length === 0) {
      return required
        ? [`${STEPS_LABEL}を空にはできません。AI が作って人間に渡したタスクには、${STEPS_LABEL}が要ります。直した${STEPS_LABEL}を steps に書いてください`]
        : [];
    }
    return stepProblems(steps);
  }
  if (!required || existing.steps.length > 0) return [];
  const handsOver = nextAssignee === "human" && existing.assigneeType !== "human";
  if (patch.description !== undefined || handsOver) {
    return [
      `このタスクには、${STEPS_LABEL}が有りません。${handsOver ? "人間に渡す時は" : "説明を直す時は"}、steps に${STEPS_LABEL}も書いてください` +
        `(人間がやる動作を、やる順に1行ずつ。1つの動作で済むタスクは、1行でよい)`,
    ];
  }
  return [];
}

/** create_task / update_task が返す、受け付けない時の文 */
export function stepsRejection(problems: string[]): string {
  return (
    `受け付けませんでした。${STEPS_LABEL}の欄の決まり(#666)に、足りない所があります。タスクは、作られて(直されて)いません。書き直して、もう一度呼んでください。\n` +
    problems.map((p) => `- ${p}`).join("\n") +
    `\n書き方: ${STEP_RULES.join(" / ")}。良い例: ${STEP_GOOD.map((s) => `「${s}」`).join("")} 悪い例: ${STEP_BAD.map((s) => `「${s}」`).join("")}。` +
    `決まりの全部は、create_task の説明に有ります。読み手は、前のやり取りを覚えていない人間です`
  );
}

/** 作業指示書(get_briefing)と、相談用のコピーに載せる形(番号つき) */
export function stepsNumbered(steps: string[]): string {
  return steps.map((s, i) => `${i + 1}. ${s}`).join("\n");
}
