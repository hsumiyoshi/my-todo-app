/**
 * 完了報告と同じ文を、同じAIが先にコメントでも書いた物を見分ける(#270)。
 * AIが答えを add_comment で書いてから、同じ文で complete_task すると、人間には同じ答えが2通並んでいた。
 * 画面と台帳の両方から使うので、データベースに触れない
 */

const REPORT_HEAD = /^✅ 完了報告\n/;

type CommentRow = { id: number; actor: string; detail: string | null };

function parse(detail: string | null): { text: string; kind?: string } {
  try {
    const d = JSON.parse(detail ?? "{}") as { text?: unknown; kind?: unknown };
    return { text: String(d.text ?? ""), kind: typeof d.kind === "string" ? d.kind : undefined };
  } catch {
    return { text: "" };
  }
}

/** 報告と同じ文の、AIのふつうのコメントの id。表示から外す(記録は残す) */
export function echoedReportIds(comments: CommentRow[]): Set<number> {
  const reports = new Set<string>();
  for (const c of comments) {
    const d = parse(c.detail);
    if (d.kind === "report") reports.add(`${c.actor}\n${d.text.replace(REPORT_HEAD, "").trim()}`);
  }
  const out = new Set<number>();
  if (reports.size === 0) return out;
  for (const c of comments) {
    if (!c.actor.startsWith("ai:")) continue;
    const d = parse(c.detail);
    if (d.kind) continue;
    if (reports.has(`${c.actor}\n${d.text.trim()}`)) out.add(c.id);
  }
  return out;
}
