import { NextRequest, NextResponse } from "next/server";
import { anonymousWriteError, authenticateApi } from "@/lib/auth";
import { deleteTerms, withdrawDrafts } from "@/lib/glossary/store";
import { glossaryError } from "@/lib/glossary/http";

/**
 * 言葉を消す { ids }。人間は承認済みの言葉も案も消せ、消した行を返す(取り消しに使う)。
 * AI は、自分が出した承認前の案だけを取り下げられる
 */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const anonymous = anonymousWriteError(actor);
  if (anonymous) return NextResponse.json({ error: anonymous }, { status: 400 });
  const body = ((await req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  try {
    if (actor === "human") return NextResponse.json({ deleted: deleteTerms(body.ids) });
    return NextResponse.json({ withdrawn: withdrawDrafts(body.ids, actor) });
  } catch (err) {
    return glossaryError(err);
  }
}
