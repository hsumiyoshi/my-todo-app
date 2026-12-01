"use client";

import { useState } from "react";

/** パスワードの保存(iPhone の「パスワード」アプリ・Edge)に、このアプリの行として残す名前。#991 */
const SAVED_NAME = "my-todo";

export default function LoginPage() {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    const res = await fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
    if (res.ok) {
      // ホーム(やる日ホライズン)へ。旧 /today 画面は撤去済みで 404 になっていた。
      // 画面の中の移動でなく、ページを読み直して移る。iPhone などは、入力欄のあるページから
      // 移った時に「パスワードを保存しますか」を出す。画面の中の移動では出ない事があり、
      // パスワードが保存されず、忘れた時に探せなかった(#991)
      window.location.assign("/");
    } else if (res.status === 503) {
      setError("パスワードがまだ設定されていません(fly secrets set APP_PASSWORD=...)");
    } else if (res.status === 429) {
      // 続けて間違えた時は、待ち時間を伝える(総当たりを防ぐため、サーバーが待たせている)
      const { retryAfter } = (await res.json().catch(() => ({}))) as { retryAfter?: number };
      setError(`続けて間違えたため、${retryAfter && retryAfter >= 60 ? `${Math.ceil(retryAfter / 60)}分` : `${retryAfter ?? 1}秒`}ほど待ってから入れ直してください`);
    } else {
      setError("パスワードが違います");
    }
  };

  return (
    <div className="login-wrap">
      <form className="login-card" onSubmit={submit}>
        <strong>my-todo</strong>
        {/* 見えない名前の欄。パスワードの保存は、名前とパスワードの組で残す物が多い。
            名前の欄が無いと、保存を出さない・どのサイトの物か分からない事がある(#991) */}
        <input
          className="login-name"
          type="text"
          name="username"
          autoComplete="username"
          value={SAVED_NAME}
          readOnly
          tabIndex={-1}
          aria-hidden="true"
        />
        <input
          type="password"
          name="password"
          autoComplete="current-password"
          aria-label="パスワード"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="パスワード"
          autoFocus
        />
        {error && <span className="error-text">{error}</span>}
        <button className="btn primary" type="submit">
          ログイン
        </button>
      </form>
    </div>
  );
}
