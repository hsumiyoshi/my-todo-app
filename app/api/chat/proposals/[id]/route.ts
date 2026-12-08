import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { ValidationError } from "@/lib/tasks";
import { applyChange, applyEstimates, dismissProposal, saveSkillFromProposal, taskFromProposal } from "@/lib/chat/store";

/**
 * 受付の札(#1156)を、タスクにする({ action: "task" })・直す札(#1161)を当てる({ action: "apply" })・
 * 頼みの札(#1225)で頼みを登録する({ action: "save" })・外す({ action: "dismiss" })。人間だけ。
 * 見積もりの札(#1245)は、選んだ行の番号を添えて付ける({ action: "estimates", seqs: [番号] })。
 * タスクにした札・直した札・登録した札・付けた札を押し直しても、同じ物を返す(二度は作らない・直さない)
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "札の番号が違います" }, { status: 400 });
  const body = (await req.json().catch(() => null)) as { action?: unknown; seqs?: unknown } | null;
  try {
    if (body?.action === "task") return NextResponse.json({ task: taskFromProposal(id) });
    if (body?.action === "apply") return NextResponse.json({ task: applyChange(id) });
    if (body?.action === "save") return NextResponse.json({ skill: saveSkillFromProposal(id) });
    if (body?.action === "estimates") return NextResponse.json({ estimates: applyEstimates(id, body.seqs) });
    if (body?.action === "dismiss") {
      dismissProposal(id);
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ error: "action は task・apply・save・dismiss・estimates のどれかです" }, { status: 400 });
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}
