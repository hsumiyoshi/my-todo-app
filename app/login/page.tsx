"use client";

import { useState } from "react";

export default function LoginPage() {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    const res = await fetch("/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password }) });
    if (res.ok) location.href = "/";
    else if (res.status === 503) setError("パスワードがまだ設定されていません(fly secrets set APP_PASSWORD=...)");
    else if (res.status === 429) {
      // 続けて間違えた時は、待ち時間を伝える(総当たりを防ぐため、サーバーが待たせている)
      const { retryAfter } = (await res.json().catch(() => ({}))) as { retryAfter?: number };
      setError(`続けて間違えたため、${retryAfter && retryAfter >= 60 ? `${Math.ceil(retryAfter / 60)}分` : `${retryAfter ?? 1}秒`}ほど待ってから入れ直してください`);
    } else setError("パスワードが違います");
  };
  return (
    <div className="login-wrap">
      <form className="card login" onSubmit={submit}>
        <h1 style={{ margin: 0 }}>練習帳</h1>
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="パスワード"
          aria-label="パスワード"
          autoComplete="current-password"
          autoFocus
        />
        {error && (
          <span className="neg" role="alert">
            {error}
          </span>
        )}
        <button className="btn primary" type="submit">ログイン</button>
      </form>
    </div>
  );
}
