"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

/** すべての端末からログアウトする(発行済みのセッションを全部無効にする。#329) */
export function LogoutAllButton() {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (!confirm("すべての端末からログアウトします。この端末も、ログインし直しになります")) return;
    setBusy(true);
    await fetch("/api/login", { method: "DELETE" }).catch(() => {});
    // 端末に残した一覧の控えも消す(落とした端末に、前に見た一覧を残さない)
    try {
      localStorage.clear();
      if ("caches" in window) for (const k of await caches.keys()) await caches.delete(k);
    } catch {
      // 消せなくてもログアウトは済んでいる
    }
    location.href = "/login";
  };
  return (
    <button className="btn danger" type="button" onClick={run} disabled={busy}>
      すべての端末からログアウト
    </button>
  );
}

/** 通知の届け先を消す(心当たりの無い届け先を外す) */
export function RemoveSubscriptionButton({ endpoint }: { endpoint: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      className="btn"
      type="button"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        await fetch("/api/push/subscribe", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ endpoint }) }).catch(() => {});
        router.refresh();
        setBusy(false);
      }}
    >
      外す
    </button>
  );
}
