"use client";

import React, { useEffect, useState } from "react";
import CopyButton from "./CopyButton";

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

/**
 * iPhone のホーム画面アプリでは、外の Safari で開く URL(iOS 17 以降の x-safari-https://)にする。
 * Safari からならユニバーサルリンクでアプリへ切り替えられる。古い iOS で開けない時のために、コピーも添える
 */
export function safariHref(url: string, iosStandalone: boolean): string {
  return iosStandalone && /^https?:\/\//.test(url) ? `x-safari-${url}` : url;
}

/** 外のリンク。iPhone のホーム画面アプリでは Safari で開き、横にコピーを置く */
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
      {ios && copy && <CopyButton text={href} title="リンクをコピー" />}
    </>
  );
}
