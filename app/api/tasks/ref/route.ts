import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { openPrerequisiteMap, resolveTaskRef } from "@/lib/deps";
import { gistsOf, maybeOld, rowsBySeq } from "@/lib/gist";
import { nightView } from "@/lib/night";
import { HELD_STATE, refState, type RefInfo, type RefPeek } from "@/lib/refState";
import type { TaskRow } from "@/lib/schema";
import { todayStr } from "@/lib/tasks";

/** 1回に引ける番号の数。1つの画面に出る番号は、これより少ない */
const MAX = 200;

/**
 * タスクの番号から ID を引く(#633)。文の中の「#616」を押して、そのタスクを開くために使う。
 * ?n=616。返すのは ID と番号だけ
 * ?ns=616,617。番号ごとの今の題名と状態(#1753。文の中の番号に添える)。無い番号は返さない
 * ?peek=616。番号を押した時の小さな窓の中身(#1753)
 */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  // 題名を返す2つは、人間の画面だけ(#1753)
  if (actor !== "human" && (req.nextUrl.searchParams.has("ns") || req.nextUrl.searchParams.has("peek"))) {
    return NextResponse.json({ error: "人間の画面だけで使えます" }, { status: 403 });
  }
  const today = todayStr();
  const night = nightView();
  const stateOf = (t: TaskRow, blocked: boolean) => (night.held.has(t.id) ? HELD_STATE : refState(t, today, blocked));
  const ns = req.nextUrl.searchParams.get("ns");
  if (ns !== null) {
    const seqs = [...new Set(ns.split(",").filter((s) => /^\d{1,9}$/.test(s)).map(Number))].slice(0, MAX);
    const refs: Record<string, RefInfo> = {};
    const waits = openPrerequisiteMap();
    for (const t of rowsBySeq(seqs)) refs[String(t.seq)] = { id: t.id, title: t.title, ...stateOf(t, waits.has(t.id)) };
    return NextResponse.json({ refs });
  }
  const peek = req.nextUrl.searchParams.get("peek");
  if (peek !== null) {
    const t = /^\d{1,9}$/.test(peek) ? rowsBySeq([Number(peek)])[0] : undefined;
    if (!t) return NextResponse.json({ error: "not found" }, { status: 404 });
    const gist = gistsOf([t], night.from).get(t.id)!;
    const decided = gist.decided && { ...gist.decided, old: t.assigneeType === "ai" && maybeOld([t.id], gist.decided.at) };
    const body: RefPeek = { id: t.id, seq: t.seq!, title: t.title, ...stateOf(t, openPrerequisiteMap().has(t.id)), ...gist, decided };
    return NextResponse.json({ peek: body });
  }
  const n = req.nextUrl.searchParams.get("n") ?? "";
  if (!/^\d{1,9}$/.test(n)) return NextResponse.json({ error: "n は番号で渡してください" }, { status: 400 });
  const task = resolveTaskRef(n);
  if (!task) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ id: task.id, seq: task.seq });
}
