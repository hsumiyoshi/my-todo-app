import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { aiFeed } from "@/lib/aiFeed";
import { questionDrafts, reportDrafts } from "@/lib/clone/drafts";

/**
 * AI画面(/ai)の材料: 呼び名のあるAIごとの、最近のやりとり(#196)。
 * 人間の画面には、未回答の質問と、選ぶ前の報告に、クローンの答えの下書き(#1261 の段2)を draft に添える
 */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  // 夜の間に AI が書いた物は、人間の画面には朝7時まで出さない(#1748)。AI には全部返す
  const columns = aiFeed(Date.now(), { night: actor === "human" });
  if (actor !== "human") return NextResponse.json({ columns });
  const threads = columns.flatMap((c) => c.threads);
  const qd = questionDrafts(threads.map((t) => t.openQuestionId).filter((id): id is number => id !== null));
  const rd = reportDrafts(threads.filter((t) => t.needsReview).map((t) => ({ id: t.task.id, reportedAt: t.task.reportedAt })));
  return NextResponse.json({
    columns: columns.map((c) => ({
      ...c,
      threads: c.threads.map((t) => {
        const draft = t.openQuestionId !== null ? qd.get(t.openQuestionId) : t.needsReview ? rd.get(t.task.id) : undefined;
        return draft ? { ...t, draft } : t;
      }),
    })),
  });
}
