import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { PathError } from "@/lib/pathRules";
import { askAboutStep, getPath } from "@/lib/paths";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

function humanOnly(req: NextRequest): NextResponse | null {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return actor === "human" ? null : NextResponse.json({ error: "人間の画面だけで使えます。AI は get_path・write_path を使ってください" }, { status: 403 });
}

/** 道筋(#1757)の1本 */
export async function GET(req: NextRequest, { params }: Params) {
  const no = humanOnly(req);
  if (no) return no;
  const path = getPath(Number((await params).id));
  return path ? NextResponse.json({ path }) : NextResponse.json({ error: "not found" }, { status: 404 });
}

/** 「この段が分からない」({ ask: 段の番号 })。担当の AI に、書き直しを頼むコメントを残す */
export async function POST(req: NextRequest, { params }: Params) {
  const no = humanOnly(req);
  if (no) return no;
  const body = (await req.json().catch(() => null)) as { ask?: unknown } | null;
  try {
    const sent = askAboutStep(Number((await params).id), Number(body?.ask));
    return sent ? NextResponse.json(sent) : NextResponse.json({ error: "この話のタスクは、どれも済んでいるか、あなたの担当です。AI に届く先がありません" }, { status: 409 });
  } catch (e) {
    if (e instanceof PathError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}
