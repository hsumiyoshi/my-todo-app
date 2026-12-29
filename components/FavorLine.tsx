"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import type { FavorBox } from "@/lib/favor/model";
import { REFRESH_EVENT } from "./QuickAdd";
import { usePolling } from "./usePolling";

/** ホームに出す、待っている頼み事(#1826)の1行。無い時は何も出さない */
export default function FavorLine() {
  const [whats, setWhats] = useState<string[]>([]);
  const load = useCallback(async () => {
    const r = await fetch("/api/favors").catch(() => null);
    if (r?.ok) setWhats(((await r.json()) as FavorBox).favors.filter((f) => f.state === "open" && f.isAsk !== "no" && !f.held).map((f) => (f.asked ? `${f.what}(返事待ち)` : f.what)));
  }, []);
  useEffect(() => {
    void load();
    window.addEventListener(REFRESH_EVENT, load);
    return () => window.removeEventListener(REFRESH_EVENT, load);
  }, [load]);
  usePolling(() => void load(), 60_000);
  if (!whats.length) return null;
  return (
    <Link href="/favors" className="favor-line">
      <span className="favor-line-head">
        頼み事 <span className="nav-count">{whats.length}</span>
      </span>
      <span className="favor-line-what">{whats.join(" / ")}</span>
    </Link>
  );
}
