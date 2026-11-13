"use client";

import React, { useState } from "react";
import { TextWithTaskRefs } from "./CommentBody";
import { copyText } from "./CopyButton";
import ExternalLink from "./ExternalLink";
import { stepParts } from "@/lib/stepRules";

/**
 * 手順の行の中の、押すとコピーできる物(#671)。人間が打つ物・貼る物を、AI が ` で囲んで書く。
 * 字そのものを押せる形にする(横に小さい印だけを置くと、スマホの指では押しにくい)
 */
function StepCopy({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={`step-copy ${copied ? "copied" : ""}`}
      title="押すと、コピーする"
      aria-label={copied ? `「${text}」をコピーしました` : `「${text}」をコピー`}
      aria-live="polite"
      onClick={async (e) => {
        e.stopPropagation();
        if (await copyText(text)) {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }
      }}
    >
      <span className="step-copy-text">{text}</span>
      {copied ? (
        <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 8.5 6.5 12 13 4.5" />
        </svg>
      ) : (
        <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
          <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
          <path d="M10.5 5.5V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5" />
        </svg>
      )}
    </button>
  );
}

/**
 * 手順の1行(#671)。開く先はリンクに、打つ物はコピーできる形に、タスクの番号はそのタスクを開くリンクにする。
 * 読み方の決まりは lib/stepRules.ts の stepParts に有る(画面とテストと、字数の確かめで同じ物を使う)
 */
export default function StepText({ text }: { text: string }) {
  return (
    <>
      {stepParts(text).map((part, i) =>
        part.kind === "link" ? (
          <ExternalLink key={i} href={part.href} className="step-link">
            {part.label}
          </ExternalLink>
        ) : part.kind === "copy" ? (
          <StepCopy key={i} text={part.text} />
        ) : (
          <TextWithTaskRefs key={i} text={part.text} />
        )
      )}
    </>
  );
}
