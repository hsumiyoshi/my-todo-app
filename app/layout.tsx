import type { Metadata, Viewport } from "next";
import { Noto_Sans_JP } from "next/font/google";
import "./globals.css";

// 基本はシステムフォント。Noto Sans JP は日本語フォントの無い環境向けフォールバック
const notoSansJP = Noto_Sans_JP({
  subsets: ["latin"],
  variable: "--font-noto",
  display: "swap",
});

export const metadata: Metadata = {
  title: "my-todo",
  description: "自分専用タスク管理",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // iOSの入力フォーカス自動ズームを抑止(ユーザーのピンチ拡大はiOS側仕様で引き続き可能)
  maximumScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ja">
      <body className={notoSansJP.variable}>{children}</body>
    </html>
  );
}
