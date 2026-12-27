import type { Metadata, Viewport } from "next";
import { TEXT_SIZE_BOOT } from "@/lib/textSize";
import { VIEWPORT } from "@/lib/viewport";
import { Noto_Sans_JP } from "next/font/google";
import HeldReplies from "@/components/HeldReplies";
import PageLog from "@/components/PageLog";
import { LAUNCH_BOOT } from "@/lib/launch";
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
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    title: "my-todo",
    statusBarStyle: "default",
  },
  icons: {
    apple: "/icons/icon-180.png",
  },
};

// 中身は lib/viewport.ts(ホームバーの帯を受け取る viewportFit: "cover" の理由もそこに書いた。#576)
export const viewport: Viewport = VIEWPORT;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ja" suppressHydrationWarning>
      <head>
        {/* 文字の大きさの設定を、描画の前に当てる(components/TextSize.tsx) */}
        <script dangerouslySetInnerHTML={{ __html: TEXT_SIZE_BOOT }} />
        {/* ホーム画面アプリを開いた時は、描く前にホライズンへ移す(#359・#906 の A1。決まりは lib/launch.ts) */}
        <script dangerouslySetInnerHTML={{ __html: LAUNCH_BOOT }} />
      </head>
      <body className={notoSansJP.variable}>
        {/* 画面の行き来の記録(#359)。画面を移っても作り直されないよう、ここに置く */}
        <PageLog />
        {/* 前のページで押し、届いていない返事を送り直す(#1625) */}
        <HeldReplies />
        {children}
      </body>
    </html>
  );
}
