"use client";

import { useEffect } from "react";
import { rememberAiAliases } from "./types";

/** AIの呼び名(事業AI など)を開いた時に1回読み、画面の名前に使う。描く物は無い */
export default function AliasLoader() {
  useEffect(() => {
    fetch("/api/ai-sessions")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { aliases?: Record<string, string> } | null) => {
        if (d?.aliases) rememberAiAliases(d.aliases);
      })
      .catch(() => {
        // 読めなければ、前に覚えた呼び名かセッション名で出す
      });
  }, []);
  return null;
}
