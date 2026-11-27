"use client";

import React, { useEffect, useState } from "react";
import CopyButton from "./CopyButton";
import { forceSafari, opensInApp, safariHref } from "./externalHref";

/**
 * iPhone のホーム画面アプリ(standalone)で開いているか。
 * この表示では外のリンクがアプリの中の簡易ブラウザで開き、GitHub などのアプリへ切り替わらない。
 * Safari とログインも別なので、非公開のリポジトリは読めなかった
 */
export function useIosStandalone(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const nav = navigator as Navigator & { standalone?: boolean };
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    setOn(ios && (nav.standalone === true || window.matchMedia("(display-mode: standalone)").matches));
  }, []);
  return on;
}

// 開き方の決まりは externalHref.ts(#900: Claude のページだけは、アプリの上の簡易ブラウザで開く)
export { opensInApp, safariHref } from "./externalHref";

/** 外のリンク。iPhone のホーム画面アプリでは Safari で開き(Claude のページはアプリの上で開く。#900)、横にコピーを置く */
export default function ExternalLink({
  href,
  children,
  className,
  title,
  copy = true,
}: {
  href: string;
  children: React.ReactNode;
  className?: string;
  title?: string;
  /** iPhone のホーム画面アプリでコピーを添えるか(横に既にコピーがある所では false) */
  copy?: boolean;
}) {
  const ios = useIosStandalone();
  return (
    <>
      <a href={safariHref(href, ios)} target="_blank" rel="noreferrer" className={className} title={title ?? href}>
        {children}
      </a>
      {/* 簡易ブラウザで開くページ(#900)には、Safari で開き直す逃げ道を添える(ログインが残らない時など) */}
      {ios && opensInApp(href) && (
        <a href={forceSafari(href)} className="ext-safari" title="Safari で開く">
          Safari
        </a>
      )}
      {ios && copy && <CopyButton text={href} title="リンクをコピー" />}
    </>
  );
}
