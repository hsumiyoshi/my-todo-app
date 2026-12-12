"use client";

import { useSecretaryName } from "./secretaryName";

/**
 * 秘書(#1261 の段2。#1371 で秘書にまとめた)の答えの下書き。AI の質問と報告のカードに、その場で出す。
 * 「この答えで送る」は、人間の答え(選び方)として、そのまま送る。「直して送る」は、書く欄に下書きを入れて開く。
 * 送り方は、出す所(AI の画面・質問箱・タスクの窓)がそれぞれ持つ。ここは見た目だけ
 */

/** サーバーの DraftView と同じ形(lib/clone/drafts.ts) */
export interface CloneDraftData {
  id: number;
  kind: "question" | "report";
  answer?: string;
  option?: number | null;
  action?: "approve" | "reject" | "withdraw";
  rejectText?: string | null;
  reason: string;
  held?: string | null;
}

const ACTION_LABEL: Record<string, string> = { approve: "完了にする", reject: "続けて依頼する", withdraw: "取り下げる" };

/** 下書きの1行目。例:「A を選ぶ」 */
export function draftText(d: CloneDraftData): string {
  if (d.kind === "question") return d.option ? `「${d.answer ?? ""}」を選ぶ` : `「${d.answer ?? ""}」と答える`;
  const a = ACTION_LABEL[d.action ?? ""] ?? d.action ?? "";
  return d.action === "reject" && d.rejectText ? `「${a}」: ${d.rejectText}` : `「${a}」を選ぶ`;
}

/** 直す欄に入れる初めの文。質問は答えの文、続けて依頼するは頼む文。直せない物(完了にする・取り下げる)は null */
export function draftEditText(d: CloneDraftData): string | null {
  if (d.kind === "question") return d.answer ?? "";
  return d.action === "reject" ? (d.rejectText ?? "") : null;
}

export default function CloneDraft({
  draft,
  busy,
  onSend,
  onEdit,
}: {
  draft: CloneDraftData;
  busy: boolean;
  onSend: () => void;
  /** 直して送る。無ければ出さない(完了にする・取り下げるの下書き) */
  onEdit?: () => void;
}) {
  const name = useSecretaryName();
  return (
    <div className="clone-draft" data-draft={draft.id} role="group" aria-label={`${name}の答えの下書き`}>
      <div className="clone-draft-head">
        <span className="clone-draft-badge">{name}の案</span>
        <span className="clone-draft-text">{draftText(draft)}</span>
      </div>
      <div className="clone-draft-reason">訳: {draft.reason}</div>
      {draft.held && (
        <div className="clone-draft-held">
          {name}は自分では答えません: {draft.held}
        </div>
      )}
      <div className="clone-draft-btns">
        <button type="button" className="btn small primary clone-draft-send" disabled={busy} onClick={onSend}>
          この答えで送る
        </button>
        {onEdit && (
          <button type="button" className="btn small clone-draft-edit" disabled={busy} onClick={onEdit}>
            直して送る
          </button>
        )}
      </div>
    </div>
  );
}
