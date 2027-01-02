"use client";

import React from "react";
import { useIosStandalone } from "./ExternalLink";
import { safariHref } from "./externalHref";

/** メニューに出すと決めたブックマーク(#1936)。/api/counts の links で届く */
export interface MenuLink {
  id: number;
  name: string;
  url: string;
}

/**
 * my-todo の外のページへの、メニューの行。開き方は、ほかの外のリンク(ExternalLink)と同じにする。
 * 行の中に「Safari」やコピーの小さなボタンは置かない。押し間違えるうえ、要る時はブックマークの画面にある
 */
export default function MenuLinks({ links, itemClass, labelClass, size = 14, onOpen }: { links: MenuLink[]; itemClass: string; labelClass: string; size?: number; onOpen?: () => void }) {
  const ios = useIosStandalone();
  return (
    <>
      {links.map((l) => (
        <a key={l.id} href={safariHref(l.url, ios)} target="_blank" rel="noreferrer" className={itemClass} title={`${l.name}(my-todo の外のページが開きます)`} onClick={onOpen}>
          <svg viewBox="0 0 16 16" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M6.5 3H3v10h10V9.5M9.5 2.5h4v4M13.5 2.5 7.5 8.5" />
          </svg>
          <span className={labelClass}>{l.name}</span>
        </a>
      ))}
    </>
  );
}
