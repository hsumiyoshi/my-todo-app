"use client";

import { useEffect, useRef, type Ref } from "react";

type Props = React.TextareaHTMLAttributes<HTMLTextAreaElement> & {
  minHeight?: number;
  /** 呼び出し側からも textarea を触る時(フォーカス等)に渡す。高さの計測と同じ要素を指す */
  ref?: Ref<HTMLTextAreaElement>;
};

/** 中身に応じて高さが自動で伸縮する textarea */
export default function AutoTextarea({ minHeight = 44, value, ref, ...rest }: Props) {
  const own = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = own.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.max(el.scrollHeight, minHeight)}px`;
  }, [value, minHeight]);

  const setRef = (el: HTMLTextAreaElement | null) => {
    own.current = el;
    if (typeof ref === "function") ref(el);
    else if (ref) (ref as { current: HTMLTextAreaElement | null }).current = el;
  };

  return <textarea ref={setRef} value={value} rows={1} style={{ overflow: "hidden", resize: "none" }} {...rest} />;
}
