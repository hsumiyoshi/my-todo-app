import type { NextConfig } from "next";

/** すべての画面と API に付ける安全のためのヘッダー */
const securityHeaders = [
  // ほかのサイトの枠(iframe)に入れさせない(クリックジャッキング対策)
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
  { key: "X-Frame-Options", value: "DENY" },
  // 一度 HTTPS で開いたら、1年は HTTPS だけで開く
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  // 練習の画面の URL を、ほかのサイトに送らない
  { key: "Referrer-Policy", value: "same-origin" },
  // マイクはこのサイトだけが使う。カメラと位置は使わない
  { key: "Permissions-Policy", value: "microphone=(self), camera=(), geolocation=()" },
];

const nextConfig: NextConfig = {
  serverExternalPackages: ["better-sqlite3"],
  output: "standalone",
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
