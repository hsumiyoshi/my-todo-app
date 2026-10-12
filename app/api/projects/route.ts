import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { topProjects } from "@/lib/tasks";

/** 使っているプロジェクト名(追加の画面の選択肢) */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json({ projects: topProjects() });
}
