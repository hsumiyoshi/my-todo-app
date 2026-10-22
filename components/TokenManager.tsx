"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { ApiToken, Scope } from "@/lib/tokens";

const SCOPE_LABEL: Record<Scope, string> = {
  full: "読み書き(AI)",
  cron: "毎時の cron だけ",
  alert: "ほかのアプリからの知らせだけ",
  backup: "暗号化したバックアップだけ",
};

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "―");

/** 用途ごとの API の鍵の発行と取り消し(#329)。鍵の値は発行した時に1回だけ出す */
export default function TokenManager({ tokens }: { tokens: ApiToken[] }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [actor, setActor] = useState("");
  const [scope, setScope] = useState<Scope>("full");
  const [issued, setIssued] = useState<{ name: string; token: string } | null>(null);
  const [error, setError] = useState("");

  const issue = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    const res = await fetch("/api/tokens", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, actor: actor || null, scope }) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return setError(body.error ?? "発行できませんでした");
    setIssued({ name, token: body.token });
    setName("");
    setActor("");
    router.refresh();
  };
  const revoke = async (id: number, label: string) => {
    if (!confirm(`鍵「${label}」を取り消します。この鍵を使っている所は、すぐに使えなくなります`)) return;
    await fetch("/api/tokens", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) });
    router.refresh();
  };

  return (
    <div className="token-manager">
      {issued && (
        <div className="token-issued" role="status">
          <strong>鍵「{issued.name}」を発行しました。この値は二度と出ません</strong>
          <code>{issued.token}</code>
          <span className="security-note">使う所(fly の secrets・環境の変数・GitHub の secrets)へ貼ったら、この画面を閉じてください。チャットやタスクには貼らないでください。</span>
          <button className="btn" type="button" onClick={() => setIssued(null)}>
            閉じる
          </button>
        </div>
      )}
      <ul className="security-list">
        {tokens.map((t) => (
          <li key={t.id} className={t.revoked_at ? "revoked" : ""}>
            <span>
              {t.name}・{SCOPE_LABEL[t.scope]}
              {t.actor ? `・${t.actor} だけ` : ""}・最後に使った {when(t.last_used_at)}
              {t.revoked_at ? `・取り消し ${when(t.revoked_at)}` : ""}
            </span>
            {!t.revoked_at && (
              <button className="btn danger" type="button" onClick={() => revoke(t.id, t.name)}>
                取り消す
              </button>
            )}
          </li>
        ))}
      </ul>
      <form className="token-form" onSubmit={issue}>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="鍵の名前(例: 開発AI)" aria-label="鍵の名前" maxLength={60} required />
        <select value={scope} onChange={(e) => setScope(e.target.value as Scope)} aria-label="用途">
          {(Object.keys(SCOPE_LABEL) as Scope[]).map((s) => (
            <option key={s} value={s}>
              {SCOPE_LABEL[s]}
            </option>
          ))}
        </select>
        {scope === "full" && (
          <input value={actor} onChange={(e) => setActor(e.target.value)} placeholder="AIの名前に結び付ける(例: claude-code:app-dev)" aria-label="AIの名前" maxLength={100} />
        )}
        <button className="btn primary" type="submit">
          発行する
        </button>
        {error && <span className="error-text">{error}</span>}
      </form>
    </div>
  );
}
