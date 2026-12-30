import { NextRequest, NextResponse } from "next/server";
import { anonymousWriteError, authenticateApi } from "@/lib/auth";
import { askQuestion, listOpenQuestions } from "@/lib/questions";
import { ValidationError } from "@/lib/tasks";
import { questionDrafts } from "@/lib/clone/drafts";
import { purposesOf } from "@/lib/purpose";
import { heldAtNight, nightView } from "@/lib/night";

/**
 * 未回答の質問一覧(待たせている順)。
 * 人間の画面には、クローンの答えの下書き(#1261 の段2)を draft に添える。AI の鍵には添えない(ほかの AI の答えを、下書きで寄せない)
 */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  // task を付けると、そのタスクの質問だけ(開いたタスクの窓が使う)
  const task = req.nextUrl.searchParams.get("task");
  const all = listOpenQuestions().filter((q) => !task || q.taskId === task);
  if (actor !== "human") return NextResponse.json({ questions: all });
  // 夜の間に預かっている物は、朝7時まで出さない(#1748)。人間が自分で開いたタスクの質問は、夜でも出す(読めるのに答えられない、を作らない)
  const night = task ? null : nightView();
  const list = all.filter((q) => !night || !heldAtNight(night, q.taskId, q.askedBy, q.createdAt));
  const drafts = questionDrafts(list.map((q) => q.id));
  // 何のためのタスクか(#1625)。題名の上に1行で出す
  const purposes = purposesOf(list.map((q) => q.taskId));
  return NextResponse.json({
    questions: list.map((q) => ({
      ...q,
      ...(drafts.has(q.id) ? { draft: drafts.get(q.id) } : {}),
      ...(purposes.has(q.taskId) ? { purpose: purposes.get(q.taskId) } : {}),
    })),
  });
}

/** 質問を発行: { taskId, text, options?, pattern_id?, pattern_note?, recommended?, recommended_reason?, human_only?, next_day?, purpose? } */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const anonymous = anonymousWriteError(actor);
  if (anonymous) return NextResponse.json({ error: anonymous }, { status: 400 });
  const body = await req.json().catch(() => null);
  if (!body?.taskId || !body?.text) {
    return NextResponse.json({ error: "taskId and text are required" }, { status: 400 });
  }
  try {
    const question = askQuestion(
      body.taskId,
      body.text,
      // 文字列以外は lib で断る(String() で包むと MCP と判定がずれた)
      // 配列でない値も lib へ渡して断らせる(黙って選択肢の無い質問を作り、MCP と判定がずれた)
      body.options ?? undefined,
      actor,
      // 質問に効く型(#807)と AI の案(#1338)と本人だけ(#1336)。MCP の ask_human と同じ名前で受ける
      {
        patternId: body.pattern_id,
        patternNote: body.pattern_note,
        recommended: body.recommended,
        recommendedReason: body.recommended_reason,
        humanOnly: body.human_only,
        nextDay: body.next_day,
        purpose: body.purpose,
      }
    );
    return NextResponse.json({ question }, { status: 201 });
  } catch (err) {
    if (err instanceof ValidationError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    throw err;
  }
}
