"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export default function LoginPage() {
  const router = useRouter();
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
      // ホーム(やる日ホライズン)へ。旧 /today 画面は撤去済みで 404 になっていた
      router.push("/");
    } else {
      setError("パスワードが違います");
    }
  };

  return (
    <div className="login-wrap">
      <form className="login-card" onSubmit={submit}>
        <strong>my-todo</strong>
        <input
          type="password"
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
