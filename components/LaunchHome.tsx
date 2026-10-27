"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { isStandalone, resumedAtLoad, urlAtLoad } from "./visit";

/**
 * ホーム画面アプリを開いた時は、ホライズンから始める(#359)。
 * iPhone はアプリを開き直すと前に開いていた画面(Todo など)を出し、マニフェストの start_url(/)を使わなかった。
 * ホライズンの先頭の「今日の始め」が目に入らず、分類別の画面はほとんど使っていなかった。
 * 次の時はその画面のまま: 30分以内の開き直し・通知から開いた時(src)・写真の取り込み・タスクの画面・今日の始め
 */
const KEEP = /^\/($|start$|capture$|login$|tasks\/)/;

export default function LaunchHome() {
  const router = useRouter();
  useEffect(() => {
    if (!isStandalone()) return;
    // 読み込んだ時の URL で決める(記録の部品が、通知の src を URL から外すため)
    const url = urlAtLoad();
    if (KEEP.test(url.pathname) || url.searchParams.has("src") || resumedAtLoad()) return;
    router.replace("/");
  }, [router]);
  return null;
}
