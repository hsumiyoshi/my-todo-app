import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "../auth";
import { ValidationError } from "../tasks";

/** 頼み事(#1826)を読む・動かす口は、人間の画面だけが使う。AI の鍵では断る(人とのやり取りが入るため) */
export function humanOnly(req: NextRequest): NextResponse | null {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "頼み事は、人間の画面だけが読めます" }, { status: 403 });
  return null;
}

/** 決まりに合わない送りは 400 で返す */
export async function answer(f: () => Promise<unknown> | unknown): Promise<NextResponse> {
  try {
    return NextResponse.json(await f());
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

export const idOf = (v: unknown): number => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new ValidationError("番号が読めません");
  return n;
};
