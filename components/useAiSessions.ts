"use client";

import { useCallback, useEffect, useState } from "react";
import { actorInfo, rememberAiAliases } from "./types";

/** 担当に選べるAIセッション。一度読めば画面を開き直すまで使い回す(呼び名を付け替えた時は読み直す) */
let aiSessionsCache: string[] | null = null;
export function useAiSessions(): { sessions: string[]; reload: () => void } {
  const [list, setList] = useState<string[]>(aiSessionsCache ?? []);
  const fetchList = useCallback(() => {
    fetch("/api/ai-sessions")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { sessions?: { id: string }[]; aliases?: Record<string, string> } | null) => {
        if (!d?.sessions) return;
        if (d.aliases) rememberAiAliases(d.aliases);
        aiSessionsCache = d.sessions.map((s) => s.id);
        setList(aiSessionsCache);
      })
      .catch(() => {
        // 読めなくても「AI(どれでも)」と手入力は使える
      });
  }, []);
  useEffect(() => {
    if (!aiSessionsCache) fetchList();
  }, [fetchList]);
  return { sessions: list, reload: fetchList };
}

/** 担当の選択肢の名前。呼び名とセッション名を並べる(どの呼び名がどのセッションか分かるように) */
export function aiOptionLabel(id: string): string {
  const label = actorInfo(`ai:${id}`).label;
  const short = id.replace(/^[\w-]+:/, "");
  return label.includes(short) ? label : `${label}(${short})`;
}
