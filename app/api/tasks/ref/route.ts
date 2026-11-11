import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { resolveTaskRef } from "@/lib/deps";

/**
 * タスクの番号から ID を引く(#633)。文の中の「#616」を押して、そのタスクを開くために使う。
 * ?n=616。返すのは ID と番号だけ(題名や中身は、開いた先の受け口が、その規則で返す)
 */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const n = req.nextUrl.searchParams.get("n") ?? "";
  if (!/^\d{1,9}$/.test(n)) return NextResponse.json({ error: "n は番号で渡してください" }, { status: 400 });
  const task = resolveTaskRef(n);
  if (!task) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ id: task.id, seq: task.seq });
}
