import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { ValidationError } from "@/lib/tasks";
import { joinPlan, leavePlan, listFixes, setPlanTheme, setTaskTheme, undoFix } from "@/lib/themeFixActions";

export const dynamic = "force-dynamic";

/**
 * テーマと計画の紐づけを、人間が手で直す(#752)。書けるのは人間の画面だけ(AI の鍵は 403)。
 * AI は自動で紐づけ、人間はそれを直す、という分け方を人間が選んだ。AI が直しを書き換えると、直した意味が無くなる
 * - GET: 手で直した物の一覧(テーマの設定の画面の「手で直した物」)
 * - POST { action, ... }:
 *   theme { taskId, categoryId } / planTheme { plan, categoryId }(categoryId が空なら直しを消す)
 *   join { taskId, plan } / leave { taskId, plan } / undo { kind: task|label|plan, key }
 */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json(listFixes());
}

const s = (v: unknown) => (typeof v === "string" ? v : "");

export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "テーマと計画の紐づけを手で直せるのは、人間だけです" }, { status: 403 });
  const b = ((await req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  try {
    switch (b.action) {
      case "theme":
        setTaskTheme(s(b.taskId), s(b.categoryId));
        break;
      case "planTheme":
        setPlanTheme(s(b.plan), s(b.categoryId));
        break;
      case "join":
        joinPlan(s(b.taskId), s(b.plan));
        break;
      case "leave":
        leavePlan(s(b.taskId), s(b.plan));
        break;
      case "undo": {
        const kind = b.kind;
        if (kind !== "task" && kind !== "label" && kind !== "plan") throw new ValidationError("kind は task・label・plan のどれかです");
        undoFix(kind, s(b.key));
        break;
      }
      default:
        throw new ValidationError("action は theme・planTheme・join・leave・undo のどれかです");
    }
    return NextResponse.json({ ok: true, fixes: listFixes() });
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}
