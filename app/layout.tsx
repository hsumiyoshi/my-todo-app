import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "my-todo",
  description: "自分専用タスク管理",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ja">
      <body>
        <div className="container">{children}</div>
      </body>
    </html>
  );
}
