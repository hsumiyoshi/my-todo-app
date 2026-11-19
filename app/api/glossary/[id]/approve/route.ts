import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { approveDraft } from "@/lib/glossary/store";
import { glossaryError, HUMAN_ONLY } from "@/lib/glossary/http";

type Params = { params: Promise<{ id: string }> };

/** AI の案を承認する。直してから承認する時は、直す欄を一緒に渡す。人間だけ */
export async function POST(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: HUMAN_ONLY }, { status: 403 });
  const id = Number((await params).id);
  if (!Number.isInteger(id)) return NextResponse.json({ error: "id が違います" }, { status: 400 });
  const body = ((await req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  try {
    return NextResponse.json({ term: approveDraft(id, body, actor) });
  } catch (err) {
    return glossaryError(err);
  }
}
