import type { Metadata, Viewport } from "next";
import { TEXT_SIZE_BOOT } from "@/lib/textSize";
import { Noto_Sans_JP } from "next/font/google";
import PageLog from "@/components/PageLog";
import LaunchHome from "@/components/LaunchHome";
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

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // iOSの入力フォーカス自動ズームを抑止(ユーザーのピンチ拡大はiOS側仕様で引き続き可能)
  maximumScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#191a1e" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ja" suppressHydrationWarning>
      <head>
        {/* 文字の大きさの設定を、描画の前に当てる(components/TextSize.tsx) */}
        <script dangerouslySetInnerHTML={{ __html: TEXT_SIZE_BOOT }} />
      </head>
      <body className={notoSansJP.variable}>
        {/* 画面の行き来の記録(#359)。画面を移っても作り直されないよう、ここに置く */}
        {/* ホーム画面アプリを開いた時は、前の画面でなくホライズンから始める(#359) */}
        <LaunchHome />
        <PageLog />
        {children}
      </body>
    </html>
  );
}
