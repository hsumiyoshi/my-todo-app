import { NextRequest, NextResponse } from "next/server";
import { anonymousWriteError, authenticateApi } from "@/lib/auth";
import { addTerm, glossaryView, proposeTerms, resolveKbForHuman, searchTerms } from "@/lib/glossary/store";
import { glossaryError } from "@/lib/glossary/http";

export const dynamic = "force-dynamic";

/**
 * 言葉の表(#766)。
 * - GET: 表の一覧・承認済みの言葉・承認待ちの案。q を渡すと、すべての表から探す(kb で絞れる)
 * - POST: 人間は、言葉を直接足す({ kb, term, means, notMeans?, example?, former? })。
 *   AI は、案を出す({ terms: [...] } か、1語の形)。案は人間が承認するまで、AI に届かない
 */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const q = req.nextUrl.searchParams.get("q") ?? "";
  const kbRaw = req.nextUrl.searchParams.get("kb") ?? "";
  try {
    const view = glossaryView();
    if (!q.trim() && !kbRaw) return NextResponse.json(view);
    const kb = kbRaw ? resolveKbForHuman(kbRaw) : undefined;
    return NextResponse.json({ ...view, terms: searchTerms(q, { kb }) });
  } catch (err) {
    return glossaryError(err);
  }
}

export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const anonymous = anonymousWriteError(actor);
  if (anonymous) return NextResponse.json({ error: anonymous }, { status: 400 });
  const body = ((await req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  try {
    if (actor === "human") return NextResponse.json({ term: addTerm(body, actor) }, { status: 201 });
    return NextResponse.json(proposeTerms(Array.isArray(body.terms) ? body.terms : [body], actor), { status: 201 });
  } catch (err) {
    return glossaryError(err);
  }
}
