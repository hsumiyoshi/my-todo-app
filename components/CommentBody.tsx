"use client";

import React from "react";
import CopyButton from "./CopyButton";
import ExternalLink from "./ExternalLink";
import TaskRefLink from "./TaskRefLink";
import { isTaskRefAt, REF_MANY, splitTaskRefs } from "@/lib/taskRefs";
import { hideAttachmentHint } from "@/lib/attachmentNoteText";
import { isRuleRow, isTableLine, mdColumns, tableRow } from "@/lib/mdTable";

/**
 * コメント本文の軽量レンダラー。外部ライブラリなしで、Markdown のよく使う書き方だけを解釈する(#806 で広げた)。
 * - 行の中: `インラインコード` / **太字** / *斜体* / ~~取り消し線~~ / [名前](URL) / URL自動リンク / タスクの番号(#616。#633)
 * - 塊: ```コードブロック``` / 「- 」「1. 」の箇条書き(字下げで入れ子) / 「- [ ] 」のチェック欄 / 「> 」の引用 /
 *   「---」の区切り線 / 「#」の見出し(大きさ3段) / 「| 」の表
 * Reactノードとして組み立てるので、HTML は文字のまま出る(XSSの心配はない)。リンクは http(s) とアプリの中の道(/…)だけにする
 */

/**
 * 文の中の URL(#1513)。半角の URL に使える文字だけで読み、全角の文字・句読点・括弧が来たらそこで止める。
 * 前は空白まで何でも読み、「https://…/abc。前と後を」の「。前と後を」までリンクに巻き込んで、開けなかった(#1380)。
 * 終わりの「.」「,」「;」「:」「!」「?」は、文の句読点と見て外す。かっこは URL に入れない(「(https://…)」の閉じを巻き込まない)。
 * 日本語の道を持つ URL は、[言葉](URL) の形で書く(その形の URL は、かっこの閉じまで読む)。下の INLINE_RE の https? の所
 */
const INLINE_RE =
  /(`[^`\n]+`|!\[[^\]\n]*\]\([^)\s]+\)|\[[^\]\n]+\]\([^)\s]+\)|\*\*[^*\n]+\*\*|~~[^~\n]+~~|\*(?![\s*])[^*\n]*?[^\s*]\*|(?<![\w])_(?![\s_])[^_\n]*?[^\s_]_(?![\w])|https?:\/\/[A-Za-z0-9\-._~:/?#@!$&*+,;=%]*[A-Za-z0-9\-_~/#@$&*+=%]|#\d{1,5}(?![\w]))/g;

/** リンクにしてよい先。http(s) と、アプリの中の道(/tasks/… など。// で始まる外の道は除く) */
export function safeHref(url: string): string | null {
  if (/^https?:\/\/\S+$/i.test(url)) return url;
  if (/^\/(?!\/)\S*$/.test(url)) return url;
  return null;
}

/**
 * 1つの文の中で、もう出した番号の覚え(#1753)。2回目からは番号だけを出す。
 * bare は、題名を添えない所(表の中。列の幅が崩れるため)。many は、番号の多い行
 */
export interface RefSeen {
  seen: Set<number>;
  bare?: boolean;
  many?: boolean;
}
export const newRefSeen = (): RefSeen => ({ seen: new Set() });
/** その番号を、題名なしで出すか。出した印も付ける */
const refProps = (refs: RefSeen, seq: number) => {
  const bare = !!refs.bare || refs.seen.has(seq);
  if (!refs.bare) refs.seen.add(seq);
  return { bare, short: refs.many };
};
/** 1つの行に、違う番号がいくつも並ぶか */
const manyRefs = (text: string) => new Set(splitTaskRefs(text).flatMap((p) => (p.seq === null ? [] : [p.seq]))).size >= REF_MANY;

/**
 * 飾りの無い文(質問の文・報告の頭)の中の、タスクの番号だけをリンクにする(#633)。
 * 番号の横に、今の題名と状態を添える(#1753)。refs(番号 → 題名。#1429)があれば、引けるまでの間に出す
 */
export function TextWithTaskRefs({ text, refs }: { text: string; refs?: Record<string, { id: string; title: string }> }) {
  return <>{refNodes(text, newRefSeen(), refs)}</>;
}

/** 上の中身。いくつかの行に分けて出す所は、同じ seen を渡して呼ぶ(2回目の番号に、題名を重ねない) */
export function refNodes(text: string, seen: RefSeen, refs?: Record<string, { title: string }>): React.ReactNode[] {
  const parts = splitTaskRefs(hideAttachmentHint(text));
  const ctx = { ...seen, many: manyRefs(text) };
  return parts.map((part, i) =>
    part.seq === null ? (
      <React.Fragment key={i}>{part.text}</React.Fragment>
    ) : (
      <TaskRefLink
        key={i}
        seq={part.seq}
        title={refs?.[String(part.seq)]?.title}
        before={i > 0 ? parts[i - 1].text : ""}
        after={i + 1 < parts.length ? parts[i + 1].text : ""}
        {...refProps(ctx, part.seq)}
      />
    )
  );
}

/**
 * 行の中の飾りを読む。inLink の時はリンクの名前の中なので、番号・URL・リンクは文字のまま出す
 * (リンクの中にリンクや押す物を入れ子にすると、どちらが開くか分からず、HTML としても誤り)
 */
function renderInline(text: string, keyBase: string, refs: RefSeen, inLink = false, around = { before: "", after: "" }): React.ReactNode[] {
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
    // 飾りの中の番号も、飾りの外に書いた題名を見る(「**#12**「棚を買う」」)
    const near = { before: around.before + text.slice(0, m.index), after: text.slice(m.index + tok.length) + around.after };
    const link = tok.match(/^(!?)\[([^\]\n]*)\]\(([^)\s]+)\)$/);
    if (tok.startsWith("`")) {
      nodes.push(<code key={key}>{tok.slice(1, -1)}</code>);
    } else if (inLink && (link || tok.startsWith("#") || /^https?:/.test(tok))) {
      nodes.push(tok);
    } else if (link) {
      // [名前](URL)。画像(![説明](URL))は埋め込まず、説明を付けたリンクにする(外の画像を勝手に読み込まない)
      const href = safeHref(link[3]);
      const label = link[1] ? `🖼 ${link[2] || "画像"}` : null;
      if (!href) nodes.push(tok);
      else if (href.startsWith("/"))
        nodes.push(
          <a key={key} href={href}>
            {label ?? renderInline(link[2], key, refs, true)}
          </a>
        );
      else
        nodes.push(
          <ExternalLink key={key} href={href}>
            {label ?? renderInline(link[2], key, refs, true)}
          </ExternalLink>
        );
    } else if (tok.startsWith("**")) {
      // 太字の中の番号や URL もリンクにする(AIは「**タスク#616**」のように強調して書く)
      nodes.push(<strong key={key}>{renderInline(tok.slice(2, -2), key, refs, inLink, near)}</strong>);
    } else if (tok.startsWith("~~")) {
      nodes.push(<del key={key}>{renderInline(tok.slice(2, -2), key, refs, inLink, near)}</del>);
    } else if (tok.startsWith("*") || tok.startsWith("_")) {
      nodes.push(<em key={key}>{renderInline(tok.slice(1, -1), key, refs, inLink, near)}</em>);
    } else if (tok.startsWith("#")) {
      // 「##」・色の指定・PR の番号は、番号と見ない(文字のまま出す)
      nodes.push(isTaskRefAt(text, m.index) ? <TaskRefLink key={key} seq={Number(tok.slice(1))} {...near} {...refProps(refs, Number(tok.slice(1)))} /> : tok);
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

/** 1行を読む。番号がいくつも並ぶ行では、添える題名を短く切る(#1753) */
const renderLine = (text: string, keyBase: string, refs: RefSeen) => renderInline(text, keyBase, { ...refs, many: manyRefs(text) });

/** 箇条書きの1項目。indent は字下げの幅(タブは4つの空白に数える) */
interface ListLine {
  indent: number;
  ordered: boolean;
  num: number;
  text: string;
  /** 項目の下に字下げして続けた行 */
  more: string[];
}
interface ListNode {
  line: ListLine;
  kids: ListNode[];
}

/** 箇条書きの行。「・」は後ろに空白が無くても箇条書きにする(日本語では「・項目」と書く事が多い) */
const LIST_RE = /^(\s*)(?:([-*+]|\d{1,9}[.)])\s+|(・)\s*)(.*)$/;
const RULE_RE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const CHECK_RE = /^\[([ xX])\]\s+(.*)$/;

const widthOf = (s: string) => s.replace(/\t/g, "    ").length;

/** 字下げの深さで入れ子にする。前の項目より深い物は、その項目の下に入れる */
function listTree(lines: ListLine[]): ListNode[] {
  const root: ListNode[] = [];
  const stack: { indent: number; list: ListNode[] }[] = [{ indent: -1, list: root }];
  for (const line of lines) {
    while (stack.length > 1 && line.indent <= stack[stack.length - 1].indent) stack.pop();
    const node: ListNode = { line, kids: [] };
    stack[stack.length - 1].list.push(node);
    stack.push({ indent: line.indent, list: node.kids });
  }
  return root;
}

/** 同じ深さの項目を、番号付きと記号の続きごとに <ol> と <ul> にする */
function renderList(nodes: ListNode[], keyBase: string, refs: RefSeen): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let i = 0;
  while (i < nodes.length) {
    const ordered = nodes[i].line.ordered;
    const run: ListNode[] = [];
    while (i < nodes.length && nodes[i].line.ordered === ordered) run.push(nodes[i++]);
    const key = `${keyBase}-${out.length}`;
    const items = run.map((n, ni) => {
      const check = n.line.text.match(CHECK_RE);
      const body = check ? check[2] : n.line.text;
      const k = `${key}-${ni}`;
      return (
        <li key={ni} className={check ? `md-task${check[1] === " " ? "" : " done"}` : undefined}>
          {check && <input type="checkbox" className="md-check" checked={check[1] !== " "} disabled readOnly aria-label={check[1] === " " ? "まだ" : "済み"} />}
          {renderLine(body, k, refs)}
          {n.line.more.map((l, li) => (
            <React.Fragment key={li}>
              <br />
              {renderLine(l, `${k}-m${li}`, refs)}
            </React.Fragment>
          ))}
          {n.kids.length > 0 && renderList(n.kids, `${k}-c`, refs)}
        </li>
      );
    });
    const start = run[0].line.num;
    out.push(
      ordered ? (
        <ol key={key} start={start !== 1 ? start : undefined}>
          {items}
        </ol>
      ) : (
        <ul key={key} className={run.some((n) => CHECK_RE.test(n.line.text)) ? "md-tasks" : undefined}>
          {items}
        </ul>
      )
    );
  }
  return out;
}

function renderTextBlock(text: string, keyBase: string, refs: RefSeen): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  const lines = text.split("\n");
  let list: ListLine[] = [];
  // AIの報告は比較を表で書く。素の「|」のまま並ぶと読めなかった(#208 のレビュー)
  let rows: string[][] = [];
  let quote: string[] = [];
  let i = 0;

  const flushTable = () => {
    if (rows.length === 0) return;
    // 区切り行(|---|)があれば、その上を見出しにする。何も書いていない見出し(| | |)は、細い灰色の帯になるだけなので出さない(#1741)
    const ruleAt = rows.findIndex(isRuleRow);
    const first = ruleAt === 1 ? rows[0] : null;
    const head = first && first.some((c) => c !== "") ? first : null;
    const body = rows.filter((r, ri) => !isRuleRow(r) && !(first && ri === 0));
    // 短い列は折り返さず、長い文の列には下限の幅を付ける(#1741。1文字ずつ縦に並ばないように)
    const colProps = mdColumns(head ? [head, ...body] : body).map(({ nowrap, floorEm }) => ({
      className: nowrap ? "md-nw" : undefined,
      style: floorEm !== null ? { minWidth: `${floorEm}em` } : undefined,
    }));
    out.push(
      <div key={`${keyBase}-tw${i}`} className="md-table-wrap">
        <table className="md-table">
          {head && (
            <thead>
              <tr>
                {head.map((c, ci) => (
                  <th key={ci} {...colProps[ci]}>
                    {renderInline(c, `${keyBase}-th${i}-${ci}`, { ...refs, bare: true })}
                  </th>
                ))}
              </tr>
            </thead>
          )}
          <tbody>
            {body.map((r, ri) => (
              <tr key={ri}>
                {r.map((c, ci) => (
                  <td key={ci} {...colProps[ci]}>
                    {renderInline(c, `${keyBase}-td${i}-${ri}-${ci}`, { ...refs, bare: true })}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
    rows = [];
  };

  const flushList = () => {
    if (list.length === 0) return;
    out.push(...renderList(listTree(list), `${keyBase}-l${i}`, refs));
    list = [];
  };

  // 「> 」の引用は、中身を同じ読み方で読む(引用の中の箇条書きや太字も効く)
  const flushQuote = () => {
    if (quote.length === 0) return;
    out.push(<blockquote key={`${keyBase}-q${i}`}>{renderTextBlock(quote.join("\n"), `${keyBase}-q${i}`, refs)}</blockquote>);
    quote = [];
  };

  for (const line of lines) {
    i += 1;
    const q = line.match(/^\s{0,3}>\s?(.*)$/);
    if (q) {
      flushList();
      flushTable();
      quote.push(q[1]);
      continue;
    }
    flushQuote();
    if (isTableLine(line)) {
      flushList();
      rows.push(tableRow(line));
      continue;
    }
    flushTable();
    // 区切り線(---)。「- - -」も箇条書きより先に読む
    if (RULE_RE.test(line)) {
      flushList();
      out.push(<hr key={`${keyBase}-hr${i}`} />);
      continue;
    }
    const item = line.match(LIST_RE);
    if (item) {
      const marker = item[2] ?? item[3];
      const ordered = /^\d/.test(marker);
      list.push({ indent: widthOf(item[1]), ordered, num: ordered ? Number.parseInt(marker, 10) : 1, text: item[4], more: [] });
      continue;
    }
    // 箇条書きの項目の下に、字下げして続けた行は、その項目の続き
    if (list.length > 0 && /^\s{2,}\S/.test(line)) {
      list[list.length - 1].more.push(line.trim());
      continue;
    }
    flushList();
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const level = Math.min(heading[1].length, 3);
      out.push(
        <p key={`${keyBase}-h${i}`} className={`md-head md-h${level}`}>
          {renderLine(heading[2], `${keyBase}-h${i}`, refs)}
        </p>
      );
    } else if (line.trim() === "") {
      out.push(<span key={`${keyBase}-sp${i}`} className="comment-para-gap" />);
    } else {
      out.push(
        <p key={`${keyBase}-p${i}`}>{renderLine(line, `${keyBase}-p${i}`, refs)}</p>
      );
    }
  }
  flushQuote();
  flushList();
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

/**
 * 頭の札(差し戻し・回答)の後に、箇条書き・引用・見出し・表が続く時は、札だけを1行目にする(#806)。
 * 札と同じ行だと記号が行の頭に来ず、人間が続けての依頼に書いた「1. 」が素の字で出た。保存した文は変えない
 */
const LABEL_RE = /^(🔙 差し戻し:|💬 回答:)[ \t]+(?=(?:[-*+]|\d{1,9}[.)])\s|・|>|#{1,6}\s|\|)/;
export function splitLabel(text: string): string {
  return text.replace(LABEL_RE, "$1\n");
}

export default function CommentBody({ text }: { text: string }) {
  // ```で分割すると奇数番目がコードブロック
  // 写真の行の、AI への読み方の案内は出さない(#906 の A4)
  const refs = newRefSeen();
  const parts = splitLabel(hideAttachmentHint(text)).split(/```(?:[a-z]*\n?)?/);
  return (
    <div className="comment-body">
      {parts.map((part, pi) =>
        pi % 2 === 1 ? (
          <CodeBlock key={pi} body={part.replace(/\n$/, "")} />
        ) : (
          <React.Fragment key={pi}>{renderTextBlock(part, `b${pi}`, refs)}</React.Fragment>
        )
      )}
    </div>
  );
}
