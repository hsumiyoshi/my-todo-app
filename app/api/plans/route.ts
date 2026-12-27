import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { nightHeldTasks } from "@/lib/night";
import { holdPlans, runningPlans } from "@/lib/plans";
import { plansWithChief } from "@/lib/chief/view";
import { planThemes } from "@/lib/themes";
import { planNotes } from "@/lib/planNotes";

/**
 * ホームの「走っている計画」(サブタスクを持ち、済んでいない段が残る親タスク)。
 * 計画ごとに、今の詰まり(#1348)・候補・解けた詰まりを chief に足す。AI の鍵でも読める(決める・外すのは人間だけ)。
 * 計画のテーマ(theme。#1483)と、人間・AI が付けた計画の名前(name。#1501。無ければ null)も添える
 */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const plans = runningPlans();
  // 計画のテーマ(#1483 の D)。ホームの目標の欄が、テーマの行の下に計画を入れる
  const themes = planThemes(plans);
  const notes = planNotes(plans.map((p) => p.key));
  const list = plansWithChief(plans);
  return NextResponse.json({
    plans: (actor === "human" ? holdPlans(list, nightHeldTasks()) : list).map((p) => ({ ...p, theme: themes.get(p.key) ?? null, name: notes.get(p.key)?.name || null })),
  });
}
