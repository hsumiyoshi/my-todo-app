import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { closeTonight, nightState } from "@/lib/night";
import { keepGoingTonight, switchNight } from "@/lib/pushQueue";

/**
 * 夜の間に AI が書いた物を、朝7時まで預かる決まり(#1748)の、今の様子と切り替え。
 * 人間の画面だけが使う(届け方を決めるのは人間。AI の鍵は断る)
 */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  return NextResponse.json({ night: nightState() });
}

/** { action }: open=今夜は続ける hold=やっぱり朝まで預かる on=夜の決まりを使う off=使わない */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { action?: unknown } | null;
  switch (body?.action) {
    case "open":
      keepGoingTonight();
      break;
    case "hold":
      closeTonight();
      break;
    case "on":
    case "off":
      switchNight(body.action === "on");
      break;
    default:
      return NextResponse.json({ error: "action は open・hold・on・off のどれかで渡してください" }, { status: 400 });
  }
  return NextResponse.json({ night: nightState() });
}
