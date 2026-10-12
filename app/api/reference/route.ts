import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { getReference } from "@/lib/reference";

/** 逆引きリファレンス(場面ごとの型と、当てた回数) */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json(getReference());
}
