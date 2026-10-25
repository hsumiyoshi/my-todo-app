"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

/** すべての端末からログアウトする(発行済みのセッションを全部無効にする。#329) */
export function LogoutAllButton() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = async () => {
    // まだ送っていない操作と書きかけは、ログアウトすると消える。数を知らせてから決めてもらう
    let pending = 0;
    let drafts = 0;
    try {
      const q = JSON.parse(localStorage.getItem("todo:queue") ?? "[]");
      pending = Array.isArray(q) ? q.length : 0;
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k?.startsWith("todo:draft:") && localStorage.getItem(k)?.trim()) drafts++;
      }
    } catch {
      // 読めない時は数を出さない
    }
    const warn = [pending ? `送信待ちの操作 ${pending}件は、送られずに消えます` : "", drafts ? `書きかけ ${drafts}件も消えます` : ""]
      .filter(Boolean)
      .map((w) => `\n${w}`)
      .join("");
    if (!confirm(`すべての端末からログアウトします。この端末も、ログインし直しになります${warn}`)) return;
    setBusy(true);
    setError("");
    // 届いたと確かめてから、端末の控えを消してログイン画面へ移る。
    // 届かなかった時に移ると、どの端末もログインしたままなのに、済んだように見えた(27回目)
    const ok = await fetch("/api/login", { method: "DELETE" })
      .then((r) => r.ok)
      .catch(() => false);
    if (!ok) {
      setBusy(false);
      setError("ログアウトできませんでした。ほかの端末もログインしたままです。つながってから、もう一度押してください");
      return;
    }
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
    <>
      <button className="btn danger" type="button" onClick={run} disabled={busy}>
        {busy ? "ログアウトしています…" : "すべての端末からログアウト"}
      </button>
      {error && (
        <p className="security-error" role="alert">
          {error}
        </p>
      )}
    </>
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
