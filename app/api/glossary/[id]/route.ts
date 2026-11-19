import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { updateTerm } from "@/lib/glossary/store";
import { glossaryError, HUMAN_ONLY } from "@/lib/glossary/http";

type Params = { params: Promise<{ id: string }> };

/** 言葉(承認済みでも案でも)を直す。渡した欄だけ変える。kb を渡すと表を移す。人間だけ */
export async function PATCH(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: HUMAN_ONLY }, { status: 403 });
  const id = Number((await params).id);
  if (!Number.isInteger(id)) return NextResponse.json({ error: "id が違います" }, { status: 400 });
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return NextResponse.json({ error: "直す中身を渡してください" }, { status: 400 });
  try {
    return NextResponse.json({ term: updateTerm(id, body, actor) });
  } catch (err) {
    return glossaryError(err);
  }
}
