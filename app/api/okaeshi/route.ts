import { NextRequest, NextResponse } from "next/server";
import { humanOnly } from "@/lib/okaeshi/http";
import { addRecord, BOOKS, listPeople, listRecords, OkaeshiInputError, type Book } from "@/lib/okaeshi/store";
import { todayStr } from "@/lib/tasks";

export const dynamic = "force-dynamic";

const bookOf = (v: string | null): Book | undefined => ((BOOKS as readonly string[]).includes(v ?? "") ? (v as Book) : undefined);

/** お返し帳(#382)の一覧と、記録のある人。人間の画面だけ(lib/okaeshi/http.ts) */
export async function GET(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const q = req.nextUrl.searchParams;
  const book = bookOf(q.get("book"));
  return NextResponse.json({
    records: listRecords({ book, person: q.get("person") || undefined, needsReturn: q.get("needs") === "1" }),
    people: listPeople(book),
  });
}

export async function POST(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const book = bookOf(typeof body?.book === "string" ? body.book : null);
  if (!book) return NextResponse.json({ error: "札(私用・事業)を選んでください" }, { status: 400 });
  try {
    return NextResponse.json({ record: addRecord(book, body, "human", todayStr()) });
  } catch (e) {
    if (e instanceof OkaeshiInputError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}
