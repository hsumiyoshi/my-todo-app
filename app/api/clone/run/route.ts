import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { CloneBusyError, startButtonRun } from "@/lib/clone/run";
import { cloneState } from "@/lib/clone/state";

export const dynamic = "force-dynamic";

/**
 * POST { kind: "wants" }: 「表を見直す」(#1261)。表を見直す回を、後ろで動かし始める。人間だけ。
 * 動いている回があれば 409。鍵が無い・月の上限に近い時は、動かさずに残した記録を返す(200。run.status = skipped)
 */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "クローンを動かせるのは、人間だけです" }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { kind?: unknown } | null;
  if (body?.kind !== "wants") return NextResponse.json({ error: "kind は wants だけです" }, { status: 400 });
  try {
    const { run, done } = startButtonRun();
    void done.catch(() => {});
    return NextResponse.json({ run, state: cloneState() }, { status: run.status === "running" ? 202 : 200 });
  } catch (e) {
    if (e instanceof CloneBusyError) return NextResponse.json({ error: e.message }, { status: 409 });
    throw e;
  }
}
