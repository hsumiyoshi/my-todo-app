import { NextRequest, NextResponse } from "next/server";
import { anonymousWriteError, authenticateApi } from "@/lib/auth";
import { listJobRuns, recordJobRun } from "@/lib/jobRuns";
import { ValidationError } from "@/lib/tasks";

export const dynamic = "force-dynamic";

/** 1回に受け取る大きさの上限(名前40字と結果120字なので、十分に余る) */
const MAX_CHARS = 2_000;

/**
 * 定期の仕事の記録(#596。lib/jobRuns.ts)を読む。新しい順。
 * 人間の画面(AI 画面の上の欄)と、AIの鍵の両方が読める。入っているのは時刻と1行の結果だけ
 */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const params = req.nextUrl.searchParams;
  const limit = Number(params.get("limit") ?? "20");
  return NextResponse.json({ runs: listJobRuns(Number.isFinite(limit) ? limit : 20, params.get("job") ?? undefined) });
}

/**
 * 定期の仕事が、回の終わりに1行を送る。本文は { job, summary, ok? }。
 * 時刻はデータベースが付ける。名前(X-Actor-Id)の無い鍵では書けない
 */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const anonymous = anonymousWriteError(actor);
  if (anonymous) return NextResponse.json({ error: anonymous }, { status: 400 });
  const text = await req.text();
  if (text.length > MAX_CHARS) return NextResponse.json({ error: "too large" }, { status: 413 });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: "JSON が読めません" }, { status: 400 });
  }
  try {
    return NextResponse.json({ run: recordJobRun(body, actor) }, { status: 201 });
  } catch (err) {
    if (err instanceof ValidationError) return NextResponse.json({ error: err.message }, { status: 400 });
    throw err;
  }
}
