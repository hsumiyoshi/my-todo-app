import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { computeStats } from "@/lib/stats";

export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json(computeStats({ includePrivate: actor === "human" }));
}
