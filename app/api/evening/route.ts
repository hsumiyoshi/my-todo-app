import { NextRequest, NextResponse } from "next/server";
import { anonymousWriteError, authenticateApi } from "@/lib/auth";
import { ValidationError } from "@/lib/tasks";
import { startEvening } from "@/lib/clone/run";
import { actEvening, eveningView, type EveningAct } from "@/lib/evening/order";
import { eveningPhase } from "@/lib/evening/rules";

export const dynamic = "force-dynamic";

/**
 * 今夜の順番(#1759)。人間の画面だけが使う。
 * GET: 20時から 0時まで、今夜の順番。まだ無ければ作り始め、making: true を返す(画面は、少し待って読み直す)。
 * POST { act, id?, text?, option?, reason? }: 押した事を当て、新しい順番を返す。act は lib/evening/order.ts の actEvening
 */
const view = () => NextResponse.json({ evening: eveningView() });

export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "今夜の順番は、人間の画面だけが読みます" }, { status: 403 });
  const now = new Date();
  if (eveningPhase(now) === "on" && startEvening(now)) return NextResponse.json({ evening: null, making: true });
  return view();
}

export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const anonymous = anonymousWriteError(actor);
  if (anonymous) return NextResponse.json({ error: anonymous }, { status: 400 });
  if (actor !== "human") return NextResponse.json({ error: "今夜の順番を動かすのは、人間だけです" }, { status: 403 });
  const body = ((await req.json().catch(() => null)) ?? {}) as EveningAct;
  try {
    actEvening(body, actor);
    return view();
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}
