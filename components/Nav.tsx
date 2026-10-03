"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const LINKS = [
  { href: "/today", label: "今日" },
  { href: "/inbox", label: "インボックス" },
  { href: "/due", label: "締切順" },
  { href: "/timeline", label: "タイムライン" },
  { href: "/stats", label: "統計" },
];

export default function Nav() {
  const pathname = usePathname();
  return (
    <nav className="topnav">
      <span className="brand">my-todo</span>
      {LINKS.map((link) => (
        <Link
          key={link.href}
          href={link.href}
          className={`navlink ${pathname === link.href ? "active" : ""}`}
        >
          {link.label}
        </Link>
      ))}
    </nav>
  );
}
