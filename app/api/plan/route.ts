import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { PLAN_DAYS, PLAN_MAX_DAYS } from "@/lib/monthPlan";
import { monthPlan } from "@/lib/monthPlanData";
import { todayStr } from "@/lib/tasks";

/**
 * 1か月の下書き(#1228)。読むだけで、タスクは変えない。
 * ?today=YYYY-MM-DD&now=HH:MM&days=N。「今日」と「今の時刻」は見ている人の時計で決まるので、画面が渡す
 * (無ければサーバーの時計を使う)。days は 1〜31 で、既定は30
 */
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

const realDate = (s: string) => DATE_RE.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const params = req.nextUrl.searchParams;
  const today = params.get("today") ?? todayStr();
  if (!realDate(today)) return NextResponse.json({ error: "today は YYYY-MM-DD で送ってください" }, { status: 400 });
  const nowRaw = params.get("now");
  const clock = new Date();
  const now = nowRaw === null ? clock.getHours() * 60 + clock.getMinutes() : TIME_RE.test(nowRaw) ? Number(nowRaw.slice(0, 2)) * 60 + Number(nowRaw.slice(3, 5)) : null;
  if (now === null) return NextResponse.json({ error: "now は HH:MM で送ってください" }, { status: 400 });
  const daysRaw = params.get("days");
  const days = daysRaw === null ? PLAN_DAYS : /^\d{1,2}$/.test(daysRaw) ? Number(daysRaw) : NaN;
  if (!(days >= 1 && days <= PLAN_MAX_DAYS)) return NextResponse.json({ error: `days は 1〜${PLAN_MAX_DAYS} で送ってください` }, { status: 400 });
  return NextResponse.json(monthPlan(today, now, days));
}
