"use client";

import React from "react";
import CopyButton from "./CopyButton";
import ExternalLink from "./ExternalLink";
import TaskRefLink from "./TaskRefLink";
import { isTaskRefAt, splitTaskRefs } from "@/lib/taskRefs";

/**
 * コメント本文の軽量レンダラー。外部ライブラリなしで
 * ```コードブロック``` / `インラインコード` / **太字** / URL自動リンク / 「- 」箇条書き / 「| 」の表 / タスクの番号(#616。#633)
 * だけを解釈する。Reactノードとして組み立てるのでXSSの心配はない。
 */

const INLINE_RE = /(`[^`\n]+`|\*\*[^*\n]+\*\*|https?:\/\/[^\s<>"')\]]+|#\d{1,5}(?![\w]))/g;

/** 飾りの無い文(質問の文・報告の頭)の中の、タスクの番号だけをリンクにする(#633) */
export function TextWithTaskRefs({ text }: { text: string }) {
  return (
    <>
      {splitTaskRefs(text).map((part, i) =>
        part.seq === null ? <React.Fragment key={i}>{part.text}</React.Fragment> : <TaskRefLink key={i} seq={part.seq} />
      )}
    </>
  );
}

function renderInline(text: string, keyBase: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  // 呼び出しごとに自分の正規表現を持つ(太字の中を同じ関数で読むので、位置の覚えを共有すると外側の読みが狂う)
  const re = new RegExp(INLINE_RE.source, "g");
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) nodes.push(text.slice(last, m.index));
    const tok = m[0];
    const key = `${keyBase}-${i++}`;
    if (tok.startsWith("`")) {
      nodes.push(<code key={key}>{tok.slice(1, -1)}</code>);
    } else if (tok.startsWith("**")) {
      // 太字の中の番号や URL もリンクにする(AIは「**タスク#616**」のように強調して書く)
      nodes.push(<strong key={key}>{renderInline(tok.slice(2, -2), key)}</strong>);
    } else if (tok.startsWith("#")) {
      // 「##」・色の指定・PR の番号は、番号と見ない(文字のまま出す)
      nodes.push(isTaskRefAt(text, m.index) ? <TaskRefLink key={key} seq={Number(tok.slice(1))} /> : tok);
    } else {
      nodes.push(
        // 長い URL も、文字は縮めずに全部置く。見た目だけを CSS で「…」に縮める(#740。
        // 前は 57字と「…」に縮めた文字を置いていて、なぞって写すと縮んだまま貼られ、開けなかった)
        <ExternalLink key={key} href={tok} className={tok.length > 60 ? "long-url" : undefined}>
          {tok}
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

/**
 * コードの囲み(```)。右上に、全体を写すコピーの印を付ける(#740。端末に打つコマンドを、選ばずに写せる)。
 * 2行以上ある時は、行ごとにも写せる印を付ける(人間は「コマンド1行毎にコピーできたほうがいい」と書いた)。
 * 空の行には付けない。写すのは行の中身だけで、行末の空白と改行は付けない
 */
function CodeBlock({ body }: { body: string }) {
  const lines = body.split("\n");
  const perLine = lines.filter((l) => l.trim()).length >= 2;
  return (
    <div className="code-block">
      <pre>
        <code>
          {perLine
            ? lines.map((line, i) => (
                <span key={i} className="code-line">
                  {line}
                  {line.trim() && <CopyButton text={line.replace(/\s+$/, "")} title="この行をコピー" />}
                  {i < lines.length - 1 ? "\n" : ""}
                </span>
              ))
            : body}
        </code>
      </pre>
      <CopyButton text={body} title="コードをコピー" />
    </div>
  );
}

export default function CommentBody({ text }: { text: string }) {
  // ```で分割すると奇数番目がコードブロック
  const parts = text.split(/```(?:[a-z]*\n?)?/);
  return (
    <div className="comment-body">
      {parts.map((part, pi) =>
        pi % 2 === 1 ? (
          <CodeBlock key={pi} body={part.replace(/\n$/, "")} />
        ) : (
          <React.Fragment key={pi}>{renderTextBlock(part, `b${pi}`)}</React.Fragment>
        )
      )}
    </div>
  );
}
