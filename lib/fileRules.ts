/**
 * タスクに添えるファイル(#1794)の決まり。画面とサーバーの両方が読むので、データベースは読まない。
 * 1つ目に作ったのは、PDF と文字のファイル(txt・md・csv・ログなど)。zip・動画・Word・Excel・音声は、まだ受け取らない
 */

export type FileKind = "pdf" | "text";

/** 1つの上限。文字のファイルは AI が全部読めるように、PDF は AI に1回で渡せるように決めた */
export const FILE_MAX: Record<FileKind, number> = { text: 2_000_000, pdf: 10_000_000 };
/** 1回に添えられる数と、合わせた大きさ(サーバーのメモリの空きが約250MBのため) */
export const MAX_FILES = 5;
export const MAX_SEND_BYTES = 20_000_000;
/** データベースに置くファイルの合計。週1回の控えに毎回入るので、控えが重くならない大きさにする */
export const MAX_TOTAL_BYTES = 100_000_000;
export const FILE_NAME_MAX = 100;
/** 片付いてから残す日数。写真(#239)と同じ */
export const FILE_KEEP_DAYS = 30;

export const KIND_LABEL: Record<FileKind, string> = { pdf: "PDF", text: "文字" };

/** 選ぶ窓に出す種類。iPhone は、ここに無い種類を選べなくする */
export const FILE_ACCEPT = ".pdf,.txt,.md,.csv,.tsv,.log,.json,.yaml,.yml,.xml,.html,.srt,.vtt,application/pdf,text/*,application/json";

/** 名前だけで、受け取れないと分かる種類。大きい物を送ってから断られないように、画面で先に止める */
const NOT_YET = /\.(zip|7z|rar|gz|tar|mp4|mov|m4v|webm|avi|mkv|mp3|m4a|wav|aac|docx?|xlsx?|pptx?|pages|numbers|key|exe|dmg|apk)$/i;

export const mb = (bytes: number) => `${bytes / 1_000_000}MB`;

/** 画面に出す大きさ。1MB 以上は小数1桁、それより小さい物は KB(1KB より小さい物は「1KB」) */
export function sizeLabel(bytes: number): string {
  if (bytes >= 999_500) return `${(bytes / 1_000_000).toFixed(1)}MB`;
  return `${Math.max(1, Math.round(bytes / 1000))}KB`;
}

/**
 * 名前を整える。道(フォルダ)を落とし、制御の字と、文字の向きを変える字を消す(「fdp.exe」を「exe.pdf」に見せる手がある)。
 * 長い名前は、末尾の種類(.pdf など)を残して縮める
 */
export function cleanName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? "";
  const name = base
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!name || /^\.+$/.test(name)) return "名前なし";
  const chars = [...name];
  if (chars.length <= FILE_NAME_MAX) return name;
  const ext = /\.[A-Za-z0-9]{1,8}$/.exec(name)?.[0] ?? "";
  return `${chars.slice(0, FILE_NAME_MAX - ext.length - 1).join("")}…${ext}`;
}

/** 送る前に、名前と大きさだけで分かる断り。無ければ null(中身は、サーバーが確かめる) */
export function refusal(name: string, bytes: number): string | null {
  const shown = cleanName(name);
  if (NOT_YET.test(name)) return `「${shown}」は、まだ添えられません(今は PDF と、文字のファイルだけです)`;
  if (bytes === 0) return `「${shown}」は、中身が空です`;
  const kind: FileKind = /\.pdf$/i.test(name) ? "pdf" : "text";
  if (bytes > FILE_MAX[kind]) return `「${shown}」が大きすぎます(${kind === "pdf" ? "PDF" : "文字のファイル"}は1つ ${mb(FILE_MAX[kind])} まで)`;
  return null;
}

/** 1回に送る数と、合わせた大きさの断り */
export function tooMany(files: { bytes: number }[]): string | null {
  if (files.length > MAX_FILES) return `ファイルは1回に${MAX_FILES}個までです`;
  if (files.reduce((n, f) => n + f.bytes, 0) > MAX_SEND_BYTES) return `ファイルは、1回に合わせて ${mb(MAX_SEND_BYTES)} までです`;
  return null;
}

/** 返信の末尾に付ける1行。AI は get_files の from を、括弧の中から読む。人間の画面は、括弧を落として、下に札を並べる */
export function fileNote(names: string[], from: number): string {
  return names.length ? `📎 ファイル ${names.length}個を添えました(get_files で from=${from} から読む): ${names.join("・")}` : "";
}

const NOTE_RE = /^📎 ファイル (\d{1,2})個を添えました\(get_files で from=(\d{1,6}) から読む\)(?:: .*)?$/gm;

/** 文の中の「添えました」の行が指す、ファイルの番号(古い順) */
export function notedPositions(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(NOTE_RE)) {
    const n = Math.min(Number(m[1]), MAX_FILES);
    for (let i = 0; i < n; i++) out.push(Number(m[2]) + i);
  }
  return [...new Set(out)];
}

/** 札を並べる時に、同じ名前を二重に出さないよう、「添えました」の行を落とす。30日たって消した後は、行の名前だけが残る */
export function withoutFileNote(text: string): string {
  return text.replace(NOTE_RE, "").trimEnd();
}

/** 人間の画面では、AI への読み方の案内を落とす */
export function hideFileHint(text: string): string {
  return text.replace(NOTE_RE, (line) => line.replace(/\(get_files で from=\d+ から読む\)/, ""));
}
