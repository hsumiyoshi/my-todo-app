import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { issueToken, listTokens, revokeToken, SCOPES, type Scope } from "@/lib/tokens";

/** 用途ごとの API の鍵(#329)。発行・取り消しは人間だけ(AIが自分で鍵を増やせないように) */
function human(req: NextRequest) {
  return authenticateApi(req) === "human";
}

export async function GET(req: NextRequest) {
  if (!human(req)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  return NextResponse.json({ tokens: listTokens() });
}

/** { name, actor?, scope } 鍵の値は、この応答で1回だけ返す */
export async function POST(req: NextRequest) {
  if (!human(req)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const body = await req.json().catch(() => null);
  const scope = body?.scope as Scope;
  if (typeof body?.name !== "string" || !SCOPES.includes(scope)) return NextResponse.json({ error: "name と scope を渡してください" }, { status: 400 });
  try {
    return NextResponse.json(issueToken(body.name, typeof body.actor === "string" ? body.actor : null, scope));
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
}

export async function DELETE(req: NextRequest) {
  if (!human(req)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const body = await req.json().catch(() => null);
  if (!Number.isInteger(body?.id)) return NextResponse.json({ error: "id を渡してください" }, { status: 400 });
  revokeToken(body.id);
  return NextResponse.json({ ok: true });
}
