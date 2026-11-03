/**
 * 関連資料の1行(#480)。説明を付けた行は「[説明](パス/URL)」の形で持つ。説明の無い行は、パス/URL だけ。
 * 持ち方(文字の配列)は変えないので、API・MCP は今までどおり読み書きでき、作業指示書では Markdown のリンクとして読める。
 * URL だけだと、後から見て何の資料か分からなかった
 */

export interface LinkParts {
  /** 説明。無ければ null */
  label: string | null;
  /** 開くパス/URL */
  target: string;
}

const LABELED = /^\[([^\]\n]+)\]\((.+)\)$/;

/** 1行を説明と行き先に分ける。行き先の中の「)」(Wikipedia の URL など)は、最後の「)」までを行き先とみなす */
export function parseLink(line: string): LinkParts {
  const s = line.trim();
  const m = s.match(LABELED);
  if (!m || !m[2].trim()) return { label: null, target: s };
  return { label: m[1].trim(), target: m[2].trim() };
}

/** 説明と行き先から1行を作る。説明が空なら行き先だけ。説明の中の [ ] と改行は、形を壊すので空白にする */
export function formatLink(label: string, target: string): string {
  const l = label.replace(/[[\]\n\r]/g, " ").replace(/\s+/g, " ").trim();
  const t = target.trim();
  return l ? `[${l}](${t})` : t;
}
