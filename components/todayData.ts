"use client";

import { useCallback, useEffect, useState } from "react";
import { REFRESH_EVENT } from "./QuickAdd";
import { fetchWithTimeout, showToast } from "./taskActions";
import { usePolling } from "./usePolling";
import type { ApiTask } from "./types";
import { todayKey } from "@/lib/todayMarkRules";
import type { DailySeries } from "@/lib/dailyMarkRules";
import type { TodayCands } from "@/lib/todayCandRules";

/**
 * 今日やる(#1477)の読み込み。ホームの今日やる・目標の欄(#1483)・タイムラインの番号の丸が使う。
 * 目標の欄(components/TodayThree.tsx)と今日やる(components/TodayMark.tsx)の両方から読むので、
 * 互いに読み合わないよう、ここに分けた
 */

/** 画面の時計で、今日やるの日を決める。1分ごとに見直す(朝4時を跨いだら読み直す) */
export function useTodayKey(): string {
  const [day, setDay] = useState(() => todayKey());
  useEffect(() => {
    const id = setInterval(() => setDay((cur) => (cur === todayKey() ? cur : todayKey())), 60_000);
    return () => clearInterval(id);
  }, []);
  return day;
}

/** 分野(テーマ)の id と名前(#1483)。/api/today が返す */
export interface TodayTheme {
  id: string;
  name: string;
}

/** その日の今日やる(済んだ物を含む)。旗や番号を変えた合図(REFRESH_EVENT)で読み直す */
export function useToday(active = true) {
  const day = useTodayKey();
  const [data, setData] = useState<{ date: string; tasks: ApiTask[]; themes?: TodayTheme[]; daily?: DailySeries[]; cands?: TodayCands | null } | null>(null);
  const load = useCallback(async () => {
    if (!active) return;
    try {
      const r = await fetchWithTimeout("/api/today");
      if (r.ok) setData((await r.json()) as NonNullable<typeof data>);
    } catch {
      // つながらない時は、前に読んだ物のまま
    }
  }, [active]);
  useEffect(() => {
    void load();
    window.addEventListener(REFRESH_EVENT, load);
    return () => window.removeEventListener(REFRESH_EVENT, load);
  }, [load, day]);
  usePolling(load, 60_000);
  // 日はサーバーが返した物を使う(画面の時計が朝4時を跨いだら、上の effect が読み直す)
  return { day: data?.date ?? day, tasks: data?.tasks ?? null, themes: data?.themes ?? [], daily: data?.daily ?? [], cands: data?.cands ?? null, reload: load };
}

/** 今日やるの口へ送る。失敗はトーストで知らせて null を返し、成功したら一覧を読み直す合図を出す */
async function post(url: string, init: RequestInit): Promise<{ task?: ApiTask } | null> {
  try {
    const r = await fetchWithTimeout(url, { ...init, headers: { "content-type": "application/json" } });
    const body = (await r.json().catch(() => null)) as { task?: ApiTask; error?: string } | null;
    if (!r.ok) {
      showToast({ text: body?.error ?? "今日やるを変えられませんでした", tone: "error" });
      return null;
    }
    window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
    return body ?? {};
  } catch {
    showToast({ text: "つながらないため、今日やるを変えられませんでした。つながってから、もう一度押してください", tone: "error" });
    return null;
  }
}

/** 送って、変わったタスクを返す。失敗した時と、タスクを返さない口では null */
export const sendToday = async (url: string, init: RequestInit): Promise<ApiTask | null> => (await post(url, init))?.task ?? null;

const act = async (body: object): Promise<boolean> => (await post("/api/today", { method: "POST", body: JSON.stringify(body) })) !== null;
/** 候補(#1781)を今日やるに入れる */
export const pickToday = (id: string) => act({ pick: { id } });
/** 候補をきょうは出さない・戻す */
export const skipToday = (id: string, on: boolean) => act({ skip: { id, on } });
/** 毎日の物(#1783)に、自動で旗を立てるかを、名前ごとに変える */
export const setDaily = (name: string, on: boolean) => sendToday("/api/today", { method: "POST", body: JSON.stringify({ daily: { name, on } }) });
/** 旗を付ける・外す */
export const markToday = (id: string, on: boolean) => sendToday(`/api/tasks/${id}`, { method: "PATCH", body: JSON.stringify({ today: on }) });
/** 番号の丸を押す(無ければ次の番号、あれば外す) */
export const pressTodayNo = (id: string) => sendToday(`/api/tasks/${id}`, { method: "PATCH", body: JSON.stringify({ todayNo: "toggle" }) });
