"use client";

import { useRouter } from "next/navigation";
import AttentionBell from "./AttentionBell";

/**
 * タスク詳細ページの見出し。プッシュ通知やリンクから直接開いた時の退路を用意する
 * (PWAにはブラウザの戻るボタンがない)
 */
export default function TaskPageHeader() {
  const router = useRouter();
  return (
    <div className="page-header">
      <button
        className="ghost-btn back-btn"
        onClick={() => {
          if (window.history.length > 1) router.back();
          else router.push("/");
        }}
      >
        ← 戻る
      </button>
      <div className="header-tools">
        <AttentionBell />
      </div>
    </div>
  );
}
