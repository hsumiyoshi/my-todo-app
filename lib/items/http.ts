import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "../auth";
import { ItemInputError } from "./model";

/**
 * もの・こと・人(#893)の画面の口は、人間の画面だけが使う。AI は MCP の item_* を使う(lib/items/mcp.ts)
 */
export function humanOnly(req: NextRequest): NextResponse | null {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "もの・こと・人の画面の口は人間の画面だけが使えます。AI は MCP の item_* を使ってください" }, { status: 403 });
  return null;
}

/** 入力の誤りは 400(見つからない物は 404)。ほかは投げ直す */
export function inputError(e: unknown): NextResponse {
  if (e instanceof ItemInputError) return NextResponse.json({ error: e.message }, { status: e.message.includes("見つかりません") ? 404 : 400 });
  throw e;
}

export const idOf = (v: string) => (/^\d{1,9}$/.test(v) ? Number(v) : null);
