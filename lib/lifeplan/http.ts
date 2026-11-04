import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "../auth";

/**
 * ライフプラン(#493)の口は、人間の画面だけが使う。AIの鍵では断る(家族の生年月日は私的な情報のため)。
 * AIに読ませるかは、後でハルキに別に聞く(#492)
 */
export function humanOnly(req: NextRequest): NextResponse | null {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "ライフプランは人間の画面だけが読めます" }, { status: 403 });
  return null;
}

export const idOf = (v: string) => (/^\d{1,12}$/.test(v) ? Number(v) : null);
