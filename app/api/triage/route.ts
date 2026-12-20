import { NextRequest, NextResponse } from "next/server";
import { anonymousWriteError, authenticateApi } from "@/lib/auth";
import { ValidationError } from "@/lib/tasks";
import { applyTriage, skipTriage, triageView } from "@/lib/clone/triage";
import { CloneBusyError, startButtonRun } from "@/lib/clone/run";

export const dynamic = "force-dynamic";

/**
 * 日付なしの仕分けの下書き(#1485)。人間の画面だけが使う。
 * GET: 行き先ごとの下書き(まだ日付なしの物だけ)と、下書きを待つ数。
 * POST { apply: "week" | "later" | "ai" | "drop", drafts: number[] }: その行き先の「このとおり」。
 *   drafts は画面が見せた下書きの番号。その分だけに当てる(画面を開いた後に足された下書きには当てない。35回目)。
 * POST { skip: taskId }: その下書きを「外す」(日付なしに残す。秘書は次の回で読む)。
 * POST { run: true }: 「下書きを作る」。秘書の仕分けの回を、後ろで動かし始める(動いている回があれば 409)
 */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "仕分けの下書きは、人間の画面だけが読みます" }, { status: 403 });
  return NextResponse.json(triageView());
}

export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const anonymous = anonymousWriteError(actor);
  if (anonymous) return NextResponse.json({ error: anonymous }, { status: 400 });
  if (actor !== "human") return NextResponse.json({ error: "仕分けの下書きを当てるのは、人間だけです" }, { status: 403 });
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  try {
    if (body?.apply !== undefined) return NextResponse.json({ ...applyTriage(body.apply, actor, new Date(), body.drafts), view: triageView() });
    if (body?.skip !== undefined) {
      const ok = skipTriage(body.skip, actor);
      return ok ? NextResponse.json({ view: triageView() }) : NextResponse.json({ error: "その下書きは見つかりません" }, { status: 404 });
    }
    if (body?.run === true) {
      const { run, done } = startButtonRun(new Date(), "triage");
      void done.catch(() => {});
      return NextResponse.json({ run }, { status: run.status === "running" ? 202 : 200 });
    }
    return NextResponse.json({ error: "apply・skip・run のどれかを送ってください" }, { status: 400 });
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    if (e instanceof CloneBusyError) return NextResponse.json({ error: e.message }, { status: 409 });
    throw e;
  }
}
