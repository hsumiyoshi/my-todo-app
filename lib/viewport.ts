import type { Viewport } from "next";

/**
 * 画面の viewport の指定(app/layout.tsx が使う)。テストから読めるよう、画面の部品と分けて置く。
 *
 * viewportFit: "cover" は、iPhone のホームバーの帯(画面下 34pt)の高さを CSS の env(safe-area-inset-bottom) で受け取るために要る(#576)。
 * ホーム画面アプリは、この指定が無くても画面の下端まで描く。しかし帯の高さは 0 のまま届く。
 * そのため、帯を避けるつもりで書いた globals.css の余白が効かず、画面下のタブの文字が帯に重なって押しにくかった
 * (本番の測り値: 画面の高さ 873 で、＋の下端が 805 = 873 − 16 − 52。帯の 34 が引かれていない)。
 *
 * cover にすると、横向きでは中身が左右の切り欠きの下まで広がる。globals.css の --safe-l / --safe-r で内側へ寄せる。
 */
export const VIEWPORT: Viewport = {
  width: "device-width",
  initialScale: 1,
  // iOSの入力フォーカス自動ズームを抑止(ユーザーのピンチ拡大はiOS側仕様で引き続き可能)
  maximumScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#191a1e" },
  ],
};
