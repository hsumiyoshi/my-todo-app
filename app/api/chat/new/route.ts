import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { chatState } from "@/lib/chat/state";
import { closeConversation } from "@/lib/chat/store";
import { liveTurn } from "@/lib/chat/turn";

/** 新しい話にする(受付のチャット #1156)。前の話は残るが、受付はもう読まない */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  if (liveTurn()) return NextResponse.json({ error: "受付が返事を書いています。書き終えてから押してください" }, { status: 409 });
  closeConversation();
  return NextResponse.json(chatState());
}
