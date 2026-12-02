import { isReportPending } from "@/lib/transitions";

/**
 * タスクの詳細のコメントを、「続けて依頼する」として送るか(#1058)。
 * 報告待ち(AI が報告し、人間が選ぶのを待っている)のタスクだけ。台帳も同じ条件で見て、外れたらふつうのコメントにする
 */
export function continuesReport(task: { status: string; reportedAt?: string | null } | null | undefined): boolean {
  return !!task && isReportPending(task);
}

/**
 * 送った文が、記録のコメントとして届いているか(応答が切れた後の確かめ)。
 * 判断待ちへのコメントは回答として「💬 回答: 本文」、報告待ちへのコメントは続けての依頼として「🔙 差し戻し: 本文」で残る(#1058)
 */
export function isSentComment(body: string, text: string): boolean {
  return body === text || body.startsWith(`💬 回答: ${text}`) || body.startsWith(`🔙 差し戻し: ${text}`);
}
