import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { getFrameSettings } from "@/lib/frames";
import { nightHeldTasks } from "@/lib/night";
import { holdPlans } from "@/lib/plans";
import { readThemeFixes } from "@/lib/themeFixes";
import { themeOverview } from "@/lib/themes";

export const dynamic = "force-dynamic";

/** テーマのページ(#736)。テーマごとの計画(段・進み具合・メモ)と、計画に入っていないタスク */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const settings = getFrameSettings();
  // 手で直した物(#752)。画面は「手で直した」の印を付ける
  const f = readThemeFixes();
  const fixed = { tasks: Object.keys(f.tasks), labels: Object.keys(f.labels), plans: f.plans.map((p) => p.taskId) };
  const held = actor === "human" ? nightHeldTasks() : new Set<string>();
  const themes = themeOverview(settings).map((t) => ({ ...t, plans: holdPlans(t.plans, held) }));
  return NextResponse.json({ themes, categories: settings.categories, fixed });
}
