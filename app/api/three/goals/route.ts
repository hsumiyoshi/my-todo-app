import { NextRequest, NextResponse } from "next/server";
import { getFrameSettings } from "@/lib/frames";
import { guarded, humanOnly } from "@/lib/three/http";
import { listGoals, setGoal } from "@/lib/three/store";

export const dynamic = "force-dynamic";

/** 目標を読む(#730)。?kind=week|year&period=…。テーマの並びも返す(ライフプランの画面の「今年の目標」の欄) */
export async function GET(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const kind = req.nextUrl.searchParams.get("kind");
  const period = req.nextUrl.searchParams.get("period") ?? "";
  if (kind !== "week" && kind !== "year") return NextResponse.json({ error: "kind は week か year です" }, { status: 400 });
  return NextResponse.json({ goals: listGoals(kind, period), themes: getFrameSettings().categories.map((c) => ({ id: c.id, name: c.name })) });
}

/** 今週・今年の目標を書く(#730)。{ kind: week|year, period, category, text, taskId?, plan? }。空の text で消す */
export async function PUT(req: NextRequest) {
  return guarded(req, (b) => ({ goal: setGoal(b) }));
}
