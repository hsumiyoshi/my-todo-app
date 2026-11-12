import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { FrameSettingsError } from "@/lib/frameRules";
import { frameFacets, frameTasks, getFrameSettings, saveFrameSettings } from "@/lib/frames";

/**
 * カテゴリの枠(#640)。GET は、設定・枠の列の元になるタスク・ルールの材料を返す。
 * ?only=settings の時は、設定だけを返す(タイムラインの帯は、タスクを読まずに描ける。段2)。
 * PUT は設定を保存する(人間の画面だけ。枠は、人間の時間の使い方を決める物なので、AIには変えさせない)
 */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const settings = getFrameSettings();
  if (req.nextUrl.searchParams.get("only") === "settings") return NextResponse.json({ settings });
  return NextResponse.json({ settings, tasks: frameTasks(settings), facets: frameFacets() });
}

export async function PUT(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "枠を決めるのは人間です" }, { status: 403 });
  const body = await req.json().catch(() => null);
  try {
    return NextResponse.json({ settings: saveFrameSettings(body) });
  } catch (e) {
    if (e instanceof FrameSettingsError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}
