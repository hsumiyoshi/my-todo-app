import type { NextConfig } from "next";

/** すべての画面と API に付ける安全のためのヘッダー(家計アプリにそろえた。#329) */
const securityHeaders = [
  // ほかのサイトの枠(iframe)に入れさせない(クリックジャッキング対策)。プラグインと <base> の差し替えも止める
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'; object-src 'none'; base-uri 'none'" },
  { key: "X-Frame-Options", value: "DENY" },
  // 一度 HTTPS で開いたら、1年は HTTPS だけで開く
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  // タスクの画面の URL を、ほかのサイトに送らない
  { key: "Referrer-Policy", value: "same-origin" },
  // 使わない端末の機能を閉じる(カメラとマイクは、写真の取り込みと話して入れる時に使う余地を残す)
  { key: "Permissions-Policy", value: "geolocation=(), payment=(), usb=()" },
];

const nextConfig: NextConfig = {
  serverExternalPackages: ["better-sqlite3"],
  output: "standalone",
  // 使っている部品の名前を出さない
  poweredByHeader: false,
  // 画像の変換(/_next/image)は使っていない。入口ごと閉じる(過去に重大な脆弱性が出た所。#329)
  images: { unoptimized: true },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // 添えた PDF(#1794)だけは、このアプリの中の枠で開く。ほかのサイトの枠には、今までどおり入れさせない
      ...["/api/files/:id", "/api/chat/files/:id"].map((source) => ({
        source,
        headers: [
          { key: "Content-Security-Policy", value: "frame-ancestors 'self'; object-src 'none'; base-uri 'none'" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
        ],
      })),
    ];
  },
};

export default nextConfig;
