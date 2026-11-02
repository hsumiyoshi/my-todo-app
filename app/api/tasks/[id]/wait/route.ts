import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { stopWaiting, waitOn } from "@/lib/waitOn";
import { ValidationError } from "@/lib/tasks";

type Params = { params: Promise<{ id: string }> };

/**
 * 待ちにする(#460)。{ title, scheduledDate?, dueDate? } で手続きのタスクを作るか、{ ref: "#22" } で既にあるタスクを指す。
 * 人間だけが押せる(あなたの番を自分で後回しにする操作のため)
 */
export async function POST(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "待ちにするのは人間です" }, { status: 403 });
  const { id } = await params;
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    const res = waitOn(id, { title: body.title, ref: body.ref, scheduledDate: body.scheduledDate, dueDate: body.dueDate }, actor);
    if (!res) return NextResponse.json({ error: "not found" }, { status: 404 });
    return NextResponse.json(res, { status: res.created ? 201 : 200 });
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

/** 待つのをやめる。終わっていない前提を外し、あなたの番に戻す */
export async function DELETE(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "待つのをやめるのは人間です" }, { status: 403 });
  const { id } = await params;
  try {
    const task = stopWaiting(id, actor);
    if (!task) return NextResponse.json({ error: "not found" }, { status: 404 });
    return NextResponse.json({ task });
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}
