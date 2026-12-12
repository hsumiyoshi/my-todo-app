import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { ValidationError } from "@/lib/tasks";
import { secretaryName, setSecretaryName } from "@/lib/chat/settings";

export const dynamic = "force-dynamic";

/**
 * 秘書の呼び名(#1371)。人間だけが読む・変える(AI の鍵は 403)。
 * GET: 今の呼び名。POST { name }: 変える(「秘書」に戻すと、入れた値を消す)。
 * 変えると決まり文が変わるので、次の話しかけで新しい話になる
 */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "秘書の呼び名は、人間だけが読みます" }, { status: 403 });
  return NextResponse.json({ name: secretaryName() });
}

export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "秘書の呼び名を変えるのは、人間だけです" }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { name?: unknown } | null;
  if (!body) return NextResponse.json({ error: "invalid json body" }, { status: 400 });
  try {
    return NextResponse.json({ name: setSecretaryName(body.name) });
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}
