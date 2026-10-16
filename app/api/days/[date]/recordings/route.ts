import { NextRequest, NextResponse } from "next/server";
import { handleError } from "@/lib/api";
import { MAX_RECORDING_BYTES, saveRecording } from "@/lib/days";
import { sameOrigin } from "@/lib/http";

/**
 * 録音を1本送る(録り直すと置き換わる)。本文は音声そのもの。
 * ?kind=recall|answer|why、Content-Type に音声の種類、X-Duration-Ms に長さ(画面が測った値)
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ date: string }> }) {
  if (!sameOrigin(req.headers)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const length = Number(req.headers.get("content-length") ?? "0");
  if (length > MAX_RECORDING_BYTES) return NextResponse.json({ error: `録音が大きすぎます(${MAX_RECORDING_BYTES / 1_000_000}MB まで)` }, { status: 413 });
  try {
    const { date } = await params;
    const data = Buffer.from(await req.arrayBuffer());
    const recording = saveRecording(date, req.nextUrl.searchParams.get("kind") ?? "", {
      data,
      mime: req.headers.get("content-type") ?? "",
      durationMs: Number(req.headers.get("x-duration-ms") ?? ""),
    });
    return NextResponse.json({ recording }, { status: 201 });
  } catch (err) {
    return handleError(err);
  }
}
