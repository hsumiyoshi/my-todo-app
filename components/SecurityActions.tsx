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

/**
 * 試しに通知を送る(#1122)。届け先ごとに、届け先が受け取ったか・断った理由を出す。
 * 「受け取った」は届け先(Apple や Google)までの話。端末の通知の設定で止まっていると、画面には出ない
 */
export function PushTestButton() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState<{ error?: string; results?: { host: string; ok: boolean; removed: boolean; text: string }[] } | null>(null);
  return (
    <div className="push-test">
      <button
        className="btn"
        type="button"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          const res = await fetch("/api/push/test", { method: "POST" }).catch(() => null);
          const body = res ? await res.json().catch(() => null) : null;
          setOut(res?.ok ? body : { error: body?.error ?? "送れませんでした" });
          setBusy(false);
          router.refresh();
        }}
      >
        {busy ? "送っています…" : "試しに通知を送る"}
      </button>
      {out?.error && <p className="security-note push-test-error">{out.error}</p>}
      {out?.results && (
        <ul className="push-test-results">
          {out.results.length === 0 && <li>届け先がありません。通知を受けたい端末で「通知: オン」にしてください</li>}
          {out.results.map((r, i) => (
            <li key={i} className={r.ok ? "ok" : "ng"}>
              {r.host}: {r.text}
              {r.removed ? "。この届け先は外しました" : ""}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
