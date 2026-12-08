import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { ValidationError } from "@/lib/tasks";
import { deleteSkill, getSkill, updateSkill } from "@/lib/chat/skills";

type Params = { params: Promise<{ id: string }> };

/** 人間だけ(#1225)。頼みの番号を読む。違えば誤りの返事 */
async function target(req: NextRequest, params: Params["params"]): Promise<{ id: number } | NextResponse> {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "頼みの番号が違います" }, { status: 400 });
  if (!getSkill(id)) return NextResponse.json({ error: "頼みが見つかりません" }, { status: 404 });
  return { id };
}

/** PATCH { name?, steps? }: 受付の頼みを直す。送らなかった欄は、そのまま */
export async function PATCH(req: NextRequest, { params }: Params) {
  const t = await target(req, params);
  if (t instanceof NextResponse) return t;
  const body = (await req.json().catch(() => null)) as { name?: unknown; steps?: unknown } | null;
  if (!body) return NextResponse.json({ error: "invalid json body" }, { status: 400 });
  try {
    return NextResponse.json({ skill: updateSkill(t.id, body) });
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

/** DELETE: 受付の頼みを消す */
export async function DELETE(req: NextRequest, { params }: Params) {
  const t = await target(req, params);
  if (t instanceof NextResponse) return t;
  deleteSkill(t.id);
  return NextResponse.json({ ok: true });
}
