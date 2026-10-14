"use client";

import React from "react";
import ExternalLink from "./ExternalLink";

/**
 * コメント本文の軽量レンダラー。外部ライブラリなしで
 * ```コードブロック``` / `インラインコード` / **太字** / URL自動リンク / 「- 」箇条書き / 「| 」の表
 * だけを解釈する。Reactノードとして組み立てるのでXSSの心配はない。
 */

const INLINE_RE = /(`[^`\n]+`|\*\*[^*\n]+\*\*|https?:\/\/[^\s<>"')\]]+)/g;

function renderInline(text: string, keyBase: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  INLINE_RE.lastIndex = 0;
  while ((m = INLINE_RE.exec(text)) !== null) {
    if (m.index > last) nodes.push(text.slice(last, m.index));
    const tok = m[0];
    const key = `${keyBase}-${i++}`;
    if (tok.startsWith("`")) {
      nodes.push(<code key={key}>{tok.slice(1, -1)}</code>);
    } else if (tok.startsWith("**")) {
      nodes.push(<strong key={key}>{tok.slice(2, -2)}</strong>);
    } else {
      nodes.push(
        <ExternalLink key={key} href={tok}>
          {tok.length > 60 ? `${tok.slice(0, 57)}…` : tok}
        </ExternalLink>
      );
    }
    last = m.index + tok.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

function renderTextBlock(text: string, keyBase: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  const lines = text.split("\n");
  let bullets: string[] = [];
  let rows: string[][] = [];
  let i = 0;

  // AIの報告は比較を表で書く。素の「|」のまま並ぶと読めなかった(#208 のレビュー)
  const cells = (line: string) =>
    line
      .trim()
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((c) => c.trim());
  const isRule = (row: string[]) => row.length > 0 && row.every((c) => /^:?-{2,}:?$/.test(c));
  const flushTable = () => {
    if (rows.length === 0) return;
    // 区切り行(|---|)があれば、その上を見出しにする
    const ruleAt = rows.findIndex(isRule);
    const head = ruleAt === 1 ? rows[0] : null;
    const body = rows.filter((r, ri) => !isRule(r) && !(head && ri === 0));
    out.push(
      <div key={`${keyBase}-tw${i}`} className="md-table-wrap">
        <table className="md-table">
          {head && (
            <thead>
              <tr>
                {head.map((c, ci) => (
                  <th key={ci}>{renderInline(c, `${keyBase}-th${i}-${ci}`)}</th>
                ))}
              </tr>
            </thead>
          )}
          <tbody>
            {body.map((r, ri) => (
              <tr key={ri}>
                {r.map((c, ci) => (
                  <td key={ci}>{renderInline(c, `${keyBase}-td${i}-${ri}-${ci}`)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
    rows = [];
  };

  const flushBullets = () => {
    if (bullets.length === 0) return;
    out.push(
      <ul key={`${keyBase}-ul${i}`}>
        {bullets.map((b, bi) => (
          <li key={bi}>{renderInline(b, `${keyBase}-li${i}-${bi}`)}</li>
        ))}
      </ul>
    );
    bullets = [];
  };

  for (const line of lines) {
    i += 1;
    if (/^\s*\|.*\|\s*$/.test(line)) {
      flushBullets();
      rows.push(cells(line));
      continue;
    }
    flushTable();
    const bullet = line.match(/^\s*[-・]\s+(.*)$/);
    if (bullet) {
      bullets.push(bullet[1]);
      continue;
    }
    flushBullets();
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    if (heading) {
      out.push(
        <p key={`${keyBase}-h${i}`} className="md-head">
          {renderInline(heading[1], `${keyBase}-h${i}`)}
        </p>
      );
    } else if (line.trim() === "") {
      out.push(<span key={`${keyBase}-sp${i}`} className="comment-para-gap" />);
    } else {
      out.push(
        <p key={`${keyBase}-p${i}`}>{renderInline(line, `${keyBase}-p${i}`)}</p>
      );
    }
  }
  flushBullets();
  flushTable();
  return out;
}

export default function CommentBody({ text }: { text: string }) {
  // ```で分割すると奇数番目がコードブロック
  const parts = text.split(/```(?:[a-z]*\n?)?/);
  return (
    <div className="comment-body">
      {parts.map((part, pi) =>
        pi % 2 === 1 ? (
          <pre key={pi}>
            <code>{part.replace(/\n$/, "")}</code>
          </pre>
        ) : (
          <React.Fragment key={pi}>{renderTextBlock(part, `b${pi}`)}</React.Fragment>
        )
      )}
    </div>
  );
}
