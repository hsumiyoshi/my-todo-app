import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { clearAside, setAside } from "@/lib/aside";
import { ValidationError } from "@/lib/tasks";

type Params = { params: Promise<{ id: string }> };

/**
 * AI の画面の「あとで」にしまう(#998)。AI か人間が書くか、次の朝(7時)になると戻る。
 * 人間だけが押せる(あなたの番を自分で後回しにする操作のため)
 */
export async function POST(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "「あとで」にしまうのは人間です" }, { status: 403 });
  const { id } = await params;
  try {
    const res = setAside(id, actor);
    if (!res) return NextResponse.json({ error: "not found" }, { status: 404 });
    return NextResponse.json(res);
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

/** 「あとで」から戻す */
export async function DELETE(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "「あとで」から戻すのは人間です" }, { status: 403 });
  const { id } = await params;
  try {
    const res = clearAside(id, actor);
    if (!res) return NextResponse.json({ error: "not found" }, { status: 404 });
    return NextResponse.json(res);
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}
