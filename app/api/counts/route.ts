import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { countsByStatus, staleTasks } from "@/lib/tasks";
import { yourTurnCounts } from "@/lib/waitOn";
import { navNews } from "@/lib/navNews";
import { pinnedTasks } from "@/lib/pins";
import { draftCount } from "@/lib/glossary/store";

export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const assignee = req.nextUrl.searchParams.get("assignee_type") ?? undefined;
  // 滞留の数はサイドバーだけが使う。stale=0 の呼び出し(スマホのメニュー・ホライズン)では数えない(#457)
  const withStale = req.nextUrl.searchParams.get("stale") !== "0";
  // あなたの番(報告・質問)は、手続きを待っている物と「あとで」にしまった物を数えない。数は waiting・aside で別に返す(#460・#998)
  // 人間の画面では、夜の間に預かっている物も数えない(#1748)
  const turn = yourTurnCounts(Date.now(), { night: actor === "human" });
  return NextResponse.json({
    counts: countsByStatus(assignee),
    review: turn.review,
    questions: turn.questions,
    waiting: turn.waiting,
    // AI の画面で「あとで」にしまった、あなたの番の物(#998)。review・questions には入れない
    aside: turn.aside,
    ...(withStale ? { stale: staleTasks().length } : {}),
    // メニューの新着(#566)。聞き取りの数を含むので、人間の画面だけに返す
    ...(actor === "human" ? { news: navNews() } : {}),
    // ピン留め(#705)。担当の絞り込みに関わらず全部返す(人間が自分で置いた物なので)。人間の画面だけが使う
    ...(actor === "human" ? { pins: pinnedTasks() } : {}),
    // 言葉の表の承認待ちの案(#766)。メニューに数だけ出す(通知はしない)。人間の画面だけが使う
    ...(actor === "human" ? { glossaryDrafts: draftCount() } : {}),
  });
}
