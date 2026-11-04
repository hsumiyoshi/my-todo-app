import { NextRequest, NextResponse } from "next/server";
import { humanOnly, idOf } from "@/lib/lifeplan/http";
import { deletePerson, LifeplanInputError, updatePerson } from "@/lib/lifeplan/store";
import { todayStr } from "@/lib/tasks";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** 家族の1人を直す。人間の画面だけ */
export async function PATCH(req: NextRequest, { params }: Ctx) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const id = idOf((await params).id);
  if (id === null) return NextResponse.json({ error: "not found" }, { status: 404 });
  const body = await req.json().catch(() => null);
  try {
    const person = updatePerson(id, body, new Date().toISOString(), Number(todayStr().slice(0, 4)));
    return person ? NextResponse.json({ person }) : NextResponse.json({ error: "not found" }, { status: 404 });
  } catch (e) {
    if (e instanceof LifeplanInputError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

/** 家族の1人を外す。人間の画面だけ */
export async function DELETE(req: NextRequest, { params }: Ctx) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const id = idOf((await params).id);
  if (id === null || !deletePerson(id)) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
