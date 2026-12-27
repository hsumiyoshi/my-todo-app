"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

/**
 * 写真から取り込む入口(#239)。スマホでは左下の＋のすぐ上に置く(文字の追加とは別の入口)。
 * PC はサイドバーの「写真から取り込む」から入るので出さない(globals.css)。道筋(#1757)では、＋と同じく文に重なるので出さない
 */
export default function CaptureFab() {
  const pathname = usePathname();
  if (pathname === "/capture" || pathname.startsWith("/paths/")) return null;
  return (
    <Link href="/capture" className="capture-fab" aria-label="写真から取り込む">
      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
        <circle cx="12" cy="13" r="3.5" />
      </svg>
    </Link>
  );
}
