import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { markAlertSeen } from "@/lib/urgent";
import { ValidationError } from "@/lib/tasks";

type Params = { params: Promise<{ id: string }> };

/** 急ぎの知らせ(#877)に「見た」を付ける。人間だけが押せる。付けると帯から消える */
export async function POST(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await params;
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) return NextResponse.json({ error: "not found" }, { status: 404 });
  try {
    if (!markAlertSeen(n, actor)) return NextResponse.json({ error: "not found" }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 403 });
    throw e;
  }
}
