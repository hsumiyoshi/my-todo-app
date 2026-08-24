"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const NAV = [
  {
    href: "/today",
    label: "今日",
    icon: (
      <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.4">
        <rect x="2" y="3" width="12" height="11" rx="2" />
        <path d="M2 6.5h12M5.5 1.5v3M10.5 1.5v3" />
      </svg>
    ),
  },
  {
    href: "/inbox",
    label: "インボックス",
    icon: (
      <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.4">
        <path d="M2 9.5V11a2.5 2.5 0 0 0 2.5 2.5h7A2.5 2.5 0 0 0 14 11V9.5" />
        <path d="M2 9.5h3.2c.4 1.2 1.4 2 2.8 2s2.4-.8 2.8-2H14" />
        <path d="M3.5 9.5 5 3.8A1.5 1.5 0 0 1 6.4 2.5h3.2A1.5 1.5 0 0 1 11 3.8l1.5 5.7" />
      </svg>
    ),
  },
  {
    href: "/due",
    label: "期限順",
    icon: (
      <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.4">
        <circle cx="8" cy="8" r="6" />
        <path d="M8 4.5V8l2.5 1.5" />
      </svg>
    ),
  },
  {
    href: "/timeline",
    label: "タイムライン",
    icon: (
      <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.4">
        <path d="M3 3v10M3 4.5h7a1 1 0 0 1 0 2H3M3 9h10a1 1 0 0 1 0 2H3" />
      </svg>
    ),
  },
  {
    href: "/stats",
    label: "統計",
    icon: (
      <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.4">
        <path d="M2.5 13.5v-4M6.5 13.5v-8M10.5 13.5v-5.5M14 13.5V2.5" strokeLinecap="round" />
      </svg>
    ),
  },
];

export default function Sidebar() {
  const pathname = usePathname();
  return (
    <aside className="sidebar">
      <div className="sidebar-brand">
        <span className="brand-mark" />
        my-todo
      </div>
      <nav className="sidebar-nav">
        {NAV.map((item) => (
          <Link
            key={item.href}
            href={item.href}
            className={`nav-item ${pathname === item.href ? "active" : ""}`}
          >
            {item.icon}
            <span>{item.label}</span>
          </Link>
        ))}
      </nav>
      <div className="sidebar-foot">
        <span className="keycap">N</span> クイック追加
      </div>
    </aside>
  );
}
