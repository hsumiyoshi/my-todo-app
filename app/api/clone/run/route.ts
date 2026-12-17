import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { CloneBusyError, startButtonRun } from "@/lib/clone/run";
import { cloneState } from "@/lib/clone/state";

export const dynamic = "force-dynamic";

/**
 * POST { kind: "wants" | "drafts" | "asks" | "propose" }: 「表を見直す」「下書きを作る」(#1261)「質問を作る」(#1336)・
 * 今の詰まりへの具体提案(#1348。画面のボタンは無い。毎時の回を待たずに確かめる時に使う)。その回を、後ろで動かし始める。人間だけ。
 * 下書きの回は、人間が任せた種類の質問に答える(段3)ところまで動く。
 * 質問の回は、1日の数を決めない(#1371)。答えていない物が上限に届いていれば、動かさずに残す(200。run.status = skipped)。
 * 動いている回があれば 409。鍵が無い・月の上限に近い時は、動かさずに残した記録を返す(200。run.status = skipped)
 */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "秘書を動かせるのは、人間だけです" }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { kind?: unknown } | null;
  if (body?.kind !== "wants" && body?.kind !== "drafts" && body?.kind !== "asks" && body?.kind !== "propose") {
    return NextResponse.json({ error: "kind は wants・drafts・asks・propose のどれかです" }, { status: 400 });
  }
  try {
    const { run, done } = startButtonRun(new Date(), body.kind);
    void done.catch(() => {});
    return NextResponse.json({ run, state: cloneState() }, { status: run.status === "running" ? 202 : 200 });
  } catch (e) {
    if (e instanceof CloneBusyError) return NextResponse.json({ error: e.message }, { status: 409 });
    throw e;
  }
}
