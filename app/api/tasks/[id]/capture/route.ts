import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { captureInfo } from "@/lib/attachments";
import { getTask } from "@/lib/tasks";

type Params = { params: Promise<{ id: string }> };

/** タスクの写真と、写真の取り込みのつながり(作ったタスク・元の取り込み)。#239 */
export async function GET(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const id = (await params).id;
  if (!getTask(id)) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json(captureInfo(id));
}
