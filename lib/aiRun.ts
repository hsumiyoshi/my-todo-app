/**
 * AI のモデルと effort(#1061)。人間がタスクを頼む時に、どのモデル・どの effort で作業してほしいかを決める。
 * 人間は「タスク依頼のタイミングで AI モデルと effort 設定を指定できる?」と聞き、3案から「欄を足す」を選んだ。
 *
 * タスクを拾うのは、もう動いている AI の会話で、その会話のモデルと effort は途中で変えられない。
 * そこで、欄があるタスクを受けた AI は、作業用の子の会話(#814 の C)をその設定で立て、子が作業する。
 * 決めるのは人間だけ(effort を上げると、時間も使用量も増えるため)。
 */
export const AI_MODELS = ["opus", "sonnet", "haiku", "fable"] as const;
export const AI_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type AiModel = (typeof AI_MODELS)[number];
export type AiEffort = (typeof AI_EFFORTS)[number];

export const AI_MODEL_LABELS: Record<AiModel, string> = { opus: "Opus", sonnet: "Sonnet", haiku: "Haiku", fable: "Fable" };

/**
 * 入力を確かめる。空・null は「指定なし」(null)。決まった名前でなければ、断る文を返す(台帳が ValidationError にする)
 */
export function parseAiRun(input: { aiModel?: unknown; aiEffort?: unknown }): { aiModel?: AiModel | null; aiEffort?: AiEffort | null; error?: string } {
  const out: { aiModel?: AiModel | null; aiEffort?: AiEffort | null; error?: string } = {};
  const pick = <T extends string>(v: unknown, list: readonly T[]): T | null | undefined => {
    if (v === undefined) return undefined;
    if (v === null || v === "") return null;
    return typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : undefined;
  };
  if (input.aiModel !== undefined) {
    const m = pick(input.aiModel, AI_MODELS);
    if (m === undefined) return { error: `モデルは ${AI_MODELS.join("・")} のどれかで送ってください` };
    out.aiModel = m;
  }
  if (input.aiEffort !== undefined) {
    const e = pick(input.aiEffort, AI_EFFORTS);
    if (e === undefined) return { error: `effort は ${AI_EFFORTS.join("・")} のどれかで送ってください` };
    out.aiEffort = e;
  }
  return out;
}

/** 人間だけが決める(effort を上げると、時間も使用量も増えるため)。AI が送った時に断る文を返す */
export function aiRunActorError(input: { aiModel?: unknown; aiEffort?: unknown }, actor: string): string | null {
  // 日課の次の回は、台帳(system)が前の回から写す
  return (input.aiModel !== undefined || input.aiEffort !== undefined) && actor !== "human" && actor !== "system"
    ? "モデルと effort は人間が決めます(AI からは変えられません)"
    : null;
}

/** 画面と知らせに出す短い名前。例「Opus・high」。どちらも無ければ空 */
export function aiRunLabel(t: { aiModel?: string | null; aiEffort?: string | null }): string {
  const model = t.aiModel ? AI_MODEL_LABELS[t.aiModel as AiModel] ?? t.aiModel : "";
  return [model, t.aiEffort ?? ""].filter(Boolean).join("・");
}

/** start_session・get_task の項目に添える形。どちらも無ければ空(欄を増やさない) */
export function aiRunOf(t: { aiModel?: string | null; aiEffort?: string | null }): { aiRun?: { model: string | null; effort: string | null } } {
  return t.aiModel || t.aiEffort ? { aiRun: { model: t.aiModel ?? null, effort: t.aiEffort ?? null } } : {};
}

/**
 * AI への決まり(MCP の start_session の guide と claim_task の説明に入れる)。
 * 動いている会話のモデルと effort は変えられないので、作業用の子の会話をその設定で立てる
 */
export const AI_RUN_RULE =
  "aiRun(model・effort)があるタスクは、人間がそのモデルと effort で作業してほしいと決めた物(#1061)。自分の会話の設定と違えば、自分では作業せず、作業用の子(8 の形)を create_session の model・effort にその値を入れて立て、タスクの番号を渡す。子が claim_task で着手し、子の名前で報告する。effort は人間がタスクで決めたので、指定してよい。model だけ・effort だけの時は、無い方を指定しない。報告には、実際に動いたモデルと effort(子の get_session の last_served_model など)を書く。組織の決まりで下がった時も、そう書く。子を立てられない時は、作業せずに ask_human で人間に聞く";
