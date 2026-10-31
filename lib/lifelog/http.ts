import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "../auth";

/** 記録庫(#406)の読む口は、人間の画面だけが使う。AIの鍵では断る(位置・決済・閲覧は私的な記録のため) */
export function humanOnly(req: NextRequest): NextResponse | null {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "記録庫は人間の画面だけが読めます" }, { status: 403 });
  return null;
}

export const idOf = (v: string) => (/^\d{1,12}$/.test(v) ? Number(v) : null);
