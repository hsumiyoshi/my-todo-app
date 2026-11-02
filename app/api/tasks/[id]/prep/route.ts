import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { requestPrep } from "@/lib/prep";
import { ValidationError } from "@/lib/tasks";

type Params = { params: Promise<{ id: string }> };

/** 先に下調べを頼む(#458)。人間だけが押せる。元のタスクの担当を人間に移すので、AI には頼ませない */
export async function POST(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "下調べを頼むのは人間です" }, { status: 403 });
  const { id } = await params;
  const body = (await req.json().catch(() => ({}))) as { note?: unknown; assigneeId?: unknown };
  try {
    // assigneeId: 頼む AI。空文字は名指しなし。無ければ元のタスクの名指しに合わせる
    const res = requestPrep(
      id,
      typeof body.note === "string" ? body.note : undefined,
      actor,
      typeof body.assigneeId === "string" ? body.assigneeId : undefined,
    );
    if (!res) return NextResponse.json({ error: "not found" }, { status: 404 });
    return NextResponse.json(res, { status: res.created ? 201 : 200 });
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}
