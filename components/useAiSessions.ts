"use client";

import { useCallback, useEffect, useState } from "react";
import { isTaskless } from "@/lib/taskless";
import { actorInfo, rememberAiAliases } from "./types";

/**
 * 担当に選べるAIセッション。一度読めば画面を開き直すまで使い回す(呼び名を付け替えた時は読み直す)。
 * sessions は呼び名のあるAIだけ(最近動いた順、動いていない物は後ろ)。others は呼び名の無いセッション。
 * 呼び名の無いセッション(試しに使った名前など)が先に並び、頼みたいAIが画面の外に出ていた(24回目)。
 * タスクを読まないAI(聞き取りAI など)は出さない。選んでも届かない(#1716)
 */
type AiLists = { sessions: string[]; others: string[] };
let aiSessionsCache: AiLists | null = null;
export function useAiSessions(): AiLists & { reload: () => void } {
  const [list, setList] = useState<AiLists>(aiSessionsCache ?? { sessions: [], others: [] });
  const fetchList = useCallback(() => {
    fetch("/api/ai-sessions")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { sessions?: { id: string }[]; aliases?: Record<string, string> } | null) => {
        if (!d?.sessions) return;
        if (d.aliases) rememberAiAliases(d.aliases);
        const named = new Set(Object.entries(d.aliases ?? {}).filter(([k, v]) => v.trim() && !isTaskless(k)).map(([k]) => k));
        const recent = d.sessions.map((s) => s.id).filter((id) => !isTaskless(id));
        aiSessionsCache = {
          sessions: [...recent.filter((id) => named.has(id)), ...[...named].filter((id) => !recent.includes(id))],
          others: recent.filter((id) => !named.has(id)),
        };
        setList(aiSessionsCache);
      })
      .catch(() => {
        // 読めなくても「AI(どれでも)」と手入力は使える
      });
  }, []);
  useEffect(() => {
    if (!aiSessionsCache) fetchList();
  }, [fetchList]);
  return { ...list, reload: fetchList };
}

/** 担当の選択肢の名前。呼び名とセッション名を並べる(どの呼び名がどのセッションか分かるように) */
export function aiOptionLabel(id: string): string {
  const label = actorInfo(`ai:${id}`).label;
  const short = id.replace(/^[\w-]+:/, "");
  return label.includes(short) ? label : `${label}(${short})`;
}
