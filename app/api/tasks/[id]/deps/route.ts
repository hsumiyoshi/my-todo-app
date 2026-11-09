import { NextRequest, NextResponse } from "next/server";
import { anonymousWriteError, authenticateApi } from "@/lib/auth";
import { setPrerequisites } from "@/lib/deps";
import { getTask, ValidationError } from "@/lib/tasks";

type Params = { params: Promise<{ id: string }> };

/** 前提をそろえる。{ dependsOn: ["#22", "36", "<uuid>"] }。空の並びで全部外す。AIが前提を減らす時は replaceAll: true が要る */
export async function PUT(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const anonymous = anonymousWriteError(actor);
  if (anonymous) return NextResponse.json({ error: anonymous }, { status: 400 });

  const { id } = await params;
  if (!getTask(id)) return NextResponse.json({ error: "not found" }, { status: 404 });
  const body = await req.json().catch(() => null);
  const refs: unknown = body?.dependsOn;
  if (!Array.isArray(refs) || !refs.every((r) => typeof r === "string" || typeof r === "number")) {
    return NextResponse.json({ error: "dependsOn は番号か ID の配列で渡してください" }, { status: 400 });
  }
  try {
    return NextResponse.json(setPrerequisites(id, refs.map(String), actor, { replaceAll: body?.replaceAll === true }));
  } catch (err) {
    if (err instanceof ValidationError) return NextResponse.json({ error: err.message }, { status: 400 });
    throw err;
  }
}
