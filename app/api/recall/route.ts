import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { markRecall, recallCard, recallDay, saveDayNote } from "@/lib/recall";
import { todayStr, ValidationError } from "@/lib/tasks";

export const dynamic = "force-dynamic";

/** 1回に受け取る大きさの上限(一言が上限いっぱいでも 4KB ほど) */
const MAX_CHARS = 8_000;

/**
 * きのうの会話を思い出す札と、自分だけの日記(#1215。lib/recall.ts)。
 * 読み書きできるのは人間の画面だけ。AIの鍵では断る
 */
function humanOnly(req: NextRequest): NextResponse | null {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "日記は人間の画面だけが読み書きできます" }, { status: 403 });
  return null;
}

async function readBody(req: NextRequest): Promise<Record<string, unknown> | NextResponse> {
  const text = await req.text();
  if (text.length > MAX_CHARS) return NextResponse.json({ error: "too large" }, { status: 413 });
  try {
    const body: unknown = JSON.parse(text);
    if (body && typeof body === "object") return body as Record<string, unknown>;
  } catch {
    // 下でまとめて断る
  }
  return NextResponse.json({ error: "JSON が読めません" }, { status: 400 });
}

const refuse = (e: unknown) => {
  if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
  throw e;
};

/** 今日出す札(無ければ null) */
export async function GET(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  return NextResponse.json({ card: recallCard(todayStr()) });
}

/** 見た(seen)・閉じた(closed)印 */
export async function POST(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const body = await readBody(req);
  if (body instanceof NextResponse) return body;
  if (body.what !== "seen" && body.what !== "closed") return NextResponse.json({ error: "what は seen か closed です" }, { status: 400 });
  try {
    markRecall(recallDay(body.day, todayStr()), body.what);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return refuse(e);
  }
}

/** 一言を残す(空なら消す) */
export async function PUT(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const body = await readBody(req);
  if (body instanceof NextResponse) return body;
  try {
    const day = recallDay(body.day, todayStr());
    return NextResponse.json({ day, note: saveDayNote(day, body.note) });
  } catch (e) {
    return refuse(e);
  }
}
