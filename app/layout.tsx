import type { Metadata, Viewport } from "next";
import Link from "next/link";
import "./globals.css";

export const metadata: Metadata = {
  title: "練習帳",
  description: "毎日1問に声で答え、考える力・日本語・話し方を鍛える",
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "練習帳", statusBarStyle: "default" },
  robots: { index: false, follow: false },
  icons: { apple: "/icons/icon-180.png" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#191a1e" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ja">
      <body>
        <header className="top">
          <Link href="/" className="brand">
            練習帳
          </Link>
          <nav>
            <Link href="/history">これまで</Link>
          </nav>
        </header>
        <main className="main">{children}</main>
      </body>
    </html>
  );
}
