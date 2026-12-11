import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { ValidationError } from "@/lib/tasks";
import { applyChange, applyEstimates, dismissProposal, saveSkillFromProposal, taskFromProposal } from "@/lib/chat/store";
import { answerJudgment, saveNoteFromProposal } from "@/lib/chat/chief";
import { applyChiefCard, chiefCardKind, differChiefCard } from "@/lib/chief/cards";

/**
 * 受付の札(#1156)を、タスクにする({ action: "task" })・直す札(#1161)を当てる({ action: "apply" })・
 * 頼みの札(#1225)で頼みを登録する({ action: "save" })・外す({ action: "dismiss" })。人間だけ。
 * 見積もりの札(#1245)は、選んだ行の番号を添えて付ける({ action: "estimates", seqs: [番号] })。
 * 覚える札(#1336)は、押すと人間の言葉としてクローンの採った決まりにする({ action: "note" })。
 * 秘書長の判断の札(#1336)は、「そのとおり」({ action: "agree" })か「違う」({ action: "differ", text?: 本当はどうするか })で答える。
 * 秘書長の振り分けと順番の札(#1348)は、「このとおりにする」({ action: "apply", to?: 渡す先 })か「違う」({ action: "differ", text? })で答える。
 * 秘書長が任されて当てた札に「違う」を送ると、元に戻し、その種類を任せるのをやめる
 * タスクにした札・直した札・登録した札・付けた札・覚えた札を押し直しても、同じ物を返す(二度は作らない・直さない)。判断に答えるのは1回だけ
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "札の番号が違います" }, { status: 400 });
  const body = (await req.json().catch(() => null)) as { action?: unknown; seqs?: unknown; text?: unknown; to?: unknown } | null;
  try {
    // 秘書長の振り分けと順番の札(#1348)は、apply と differ を札の種類で分ける
    if (chiefCardKind(id) && (body?.action === "apply" || body?.action === "differ")) {
      return NextResponse.json({ chief: body.action === "apply" ? applyChiefCard(id, "human", body.to) : differChiefCard(id, body.text) });
    }
    if (body?.action === "task") return NextResponse.json({ task: taskFromProposal(id) });
    if (body?.action === "apply") return NextResponse.json({ task: applyChange(id) });
    if (body?.action === "save") return NextResponse.json({ skill: saveSkillFromProposal(id) });
    if (body?.action === "estimates") return NextResponse.json({ estimates: applyEstimates(id, body.seqs) });
    if (body?.action === "note") return NextResponse.json({ note: saveNoteFromProposal(id) });
    if (body?.action === "agree" || body?.action === "differ") return NextResponse.json({ judgment: answerJudgment(id, body.action, body.text) });
    if (body?.action === "dismiss") {
      dismissProposal(id);
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ error: "action は task・apply・save・dismiss・estimates・note・agree・differ のどれかです" }, { status: 400 });
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}
