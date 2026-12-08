import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { ValidationError } from "@/lib/tasks";
import { addSkill, listSkills, SKILL_MAX, SKILL_NAME_MAX, SKILL_STEPS_MAX } from "@/lib/chat/skills";

export const dynamic = "force-dynamic";

/**
 * 受付の「頼み」(#1225)。人間の画面だけが使う(AI の鍵は断る。頼みは人間と受付の間の物)。
 * GET: 登録した頼みと、名前・手順・数の上限
 */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  return NextResponse.json({ skills: listSkills(), limits: { name: SKILL_NAME_MAX, steps: SKILL_STEPS_MAX, max: SKILL_MAX } });
}

/** POST { name, steps }: 頼みを足す */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { name?: unknown; steps?: unknown } | null;
  if (!body) return NextResponse.json({ error: "invalid json body" }, { status: 400 });
  try {
    return NextResponse.json({ skill: addSkill(body) }, { status: 201 });
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}
