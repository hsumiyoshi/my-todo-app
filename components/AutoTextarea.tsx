"use client";

import { useEffect, useRef } from "react";

type Props = React.TextareaHTMLAttributes<HTMLTextAreaElement> & { minHeight?: number };

/** 中身に応じて高さが自動で伸縮する textarea */
export default function AutoTextarea({ minHeight = 44, value, ...rest }: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.max(el.scrollHeight, minHeight)}px`;
  }, [value, minHeight]);

  return <textarea ref={ref} value={value} rows={1} style={{ overflow: "hidden", resize: "none" }} {...rest} />;
}
