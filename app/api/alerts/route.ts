import { NextRequest, NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { authenticateApi } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { track } from "@/lib/security";

/** 1時間に受ける知らせの上限(漏れた鍵で、スマホを通知で埋めさせない) */
const PER_HOUR = 30;

/**
 * ほかのアプリ(家計・旅程)からの守りの知らせ(#329)。{ app, title, body } をスマホへ送り、守りの記録に残す。
 * 呼べるのは用途「alert」か「full」の鍵(lib/tokens.ts)
 */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = await req.json().catch(() => null);
  const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max) : "");
  const app = text(body?.app, 20);
  const title = text(body?.title, 60);
  if (!app || !title) return NextResponse.json({ error: "app と title を渡してください" }, { status: 400 });
  const since = new Date(Date.now() - 3600_000).toISOString();
  const n = getDb().get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM security_events WHERE kind = 'app_alert' AND at >= ${since}`)!.n;
  if (n >= PER_HOUR) return NextResponse.json({ error: "too many alerts" }, { status: 429 });
  track("app_alert", { headers: req.headers, actor, detail: `${app}: ${title}\n${text(body?.body, 200)}` });
  return NextResponse.json({ ok: true });
}
