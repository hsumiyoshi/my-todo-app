import { NextRequest, NextResponse } from "next/server";
import { anonymousWriteError, authenticateApi } from "@/lib/auth";
import { addDayNote, listDays } from "@/lib/days";
import { ValidationError } from "@/lib/tasks";

/** その日がどういう日か(祝日と注記)。?from=YYYY-MM-DD&to=YYYY-MM-DD(最長62日) */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const from = req.nextUrl.searchParams.get("from") ?? "";
  const to = req.nextUrl.searchParams.get("to") ?? from;
  try {
    return NextResponse.json({ days: listDays(from, to) });
  } catch (err) {
    if (err instanceof ValidationError) return NextResponse.json({ error: err.message }, { status: 400 });
    throw err;
  }
}

/** 注記を付ける。{ date, label, yearly?, endDate?, numbered? }(endDate で date〜endDate の各日に出す) */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const anonymous = anonymousWriteError(actor);
  if (anonymous) return NextResponse.json({ error: anonymous }, { status: 400 });
  const body = await req.json().catch(() => null);
  if (typeof body?.date !== "string" || typeof body?.label !== "string") {
    return NextResponse.json({ error: "date と label を文字で渡してください" }, { status: 400 });
  }
  try {
    const endDate = typeof body.endDate === "string" && body.endDate ? body.endDate : undefined;
    return NextResponse.json(
      { day: addDayNote(body.date, body.label, actor, body.yearly === true, { endDate, numbered: body.numbered === true }) },
      { status: 201 }
    );
  } catch (err) {
    if (err instanceof ValidationError) return NextResponse.json({ error: err.message }, { status: 400 });
    throw err;
  }
}
