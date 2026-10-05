"use client";

import { STATUS_DOT } from "./types";

/** ステータスを形で表現するアイコン(色は STATUS_DOT と共通) */
export default function StatusIcon({ status, size = 14 }: { status: string; size?: number }) {
  const color = (STATUS_DOT[status] ?? STATUS_DOT.todo).color;
  const common = { width: size, height: size, viewBox: "0 0 14 14" };

  switch (status) {
    case "inbox":
      return (
        <svg {...common} fill="none" stroke={color} strokeWidth="1.3" strokeLinejoin="round">
          <path d="M2.6 3h8.8l1.1 5v2.5a1 1 0 0 1-1 1H2.5a1 1 0 0 1-1-1V8z" />
          <path d="M1.5 8h3.2c.3 1 1.2 1.7 2.3 1.7S9 9 9.3 8h3.2" />
        </svg>
      );
    case "backlog":
      return (
        <svg {...common} fill="none" stroke={color} strokeWidth="1.5">
          <circle cx="7" cy="7" r="5.2" strokeDasharray="2.4 2.1" />
        </svg>
      );
    case "todo":
      return (
        <svg {...common} fill="none" stroke={color} strokeWidth="1.5">
          <circle cx="7" cy="7" r="5.2" />
        </svg>
      );
    case "doing":
      return (
        <svg {...common}>
          <circle cx="7" cy="7" r="5.2" fill="none" stroke={color} strokeWidth="1.5" />
          <path d="M7 2.8 A4.2 4.2 0 0 1 7 11.2 Z" fill={color} />
        </svg>
      );
    case "waiting":
      return (
        <svg {...common}>
          <circle cx="7" cy="7" r="5.8" fill={color} />
          <path d="M7 4v3.2l2.1 1.5" fill="none" stroke="#fff" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      );
    case "waiting_ext":
      return (
        <svg {...common} fill="none" stroke={color} strokeWidth="1.4">
          <circle cx="7" cy="7" r="5.2" />
          <path d="M7 4.2v3l2 1.4" strokeLinecap="round" />
        </svg>
      );
    case "done":
      return (
        <svg {...common}>
          <circle cx="7" cy="7" r="5.8" fill={color} />
          <path d="M4.3 7.3 6.3 9.3 9.8 5.2" fill="none" stroke="#fff" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "archived":
      return (
        <svg {...common} fill="none" stroke={color} strokeWidth="1.3">
          <rect x="1.8" y="2.5" width="10.4" height="3" rx="0.8" />
          <path d="M2.8 5.5v5a1 1 0 0 0 1 1h6.4a1 1 0 0 0 1-1v-5" />
          <path d="M5.5 7.8h3" strokeLinecap="round" />
        </svg>
      );
    default:
      return (
        <svg {...common} fill="none" stroke={color} strokeWidth="1.5">
          <circle cx="7" cy="7" r="5.2" />
        </svg>
      );
  }
}
