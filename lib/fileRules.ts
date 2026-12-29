/**
 * タスクに添えるファイル(#1794)の決まり。画面とサーバーの両方が読むので、データベースは読まない。
 * PDF と文字のファイルは小さいので、コメントと一緒に送り、データベースに置く。
 * zip・動画・音声・Office(Word・Excel・PowerPoint)は大きいので、先に少しずつ送り、ディスクに置く
 */

export type FileKind = "pdf" | "text" | "zip" | "video" | "audio" | "office";
export type BigKind = Exclude<FileKind, "pdf" | "text">;

/** 1つの上限。文字のファイルは AI が全部読めるように、PDF は AI に1回で渡せるように決めた。大きい物は、人間が選んだ大きさ */
export const FILE_MAX: Record<FileKind, number> = { text: 2_000_000, pdf: 10_000_000, zip: 30_000_000, video: 50_000_000, audio: 30_000_000, office: 30_000_000 };
/** 1回に添えられる数と、合わせた大きさ(サーバーのメモリの空きが約250MBのため) */
export const MAX_FILES = 5;
export const MAX_SEND_BYTES = 20_000_000;
/** 1回に送れる動画の数と、大きい物(zip・動画・音声・Office)を合わせた大きさ */
export const MAX_VIDEOS = 1;
export const MAX_BIG_SEND_BYTES = 60_000_000;
/** データベースに置くファイルの合計。週1回の控えに毎回入るので、控えが重くならない大きさにする */
export const MAX_TOTAL_BYTES = 100_000_000;
/** ディスクに置くファイルの合計。データベースの分と合わせて500MB(人間が選んだ「今の保存場所のまま作る」の上限) */
export const MAX_STORE_BYTES = 400_000_000;
/** 大きい物を、少しずつ送る時の1切れ。サーバーのメモリに載るのは、この大きさだけ */
export const UPLOAD_PIECE = 2_000_000;
/** 動画に付ける場面の絵の数。AI は動画をそのまま見られないので、画面が送る前に作る */
export const MAX_SCENES = 8;
export const FILE_NAME_MAX = 100;
/** 片付いてから残す日数。写真(#239)と同じ */
export const FILE_KEEP_DAYS = 30;

const LABEL: Record<FileKind, string> = { pdf: "PDF", text: "文字", zip: "zip", video: "動画", audio: "音声", office: "Office" };

/** 札と AI に出す種類の名前。Office は、名前の末尾から Word・Excel・PowerPoint に分ける */
export function kindLabel(kind: FileKind, name = ""): string {
  if (kind !== "office") return LABEL[kind];
  const ext = /\.(doc|xls|ppt)[xm]?$/i.exec(name)?.[1]?.toLowerCase();
  return ext === "doc" ? "Word" : ext === "xls" ? "Excel" : ext === "ppt" ? "PowerPoint" : LABEL.office;
}

/** 選ぶ窓に出す種類(PDF と文字のファイル)。iPhone は、ここに無い種類を選べなくする */
export const SMALL_ACCEPT = ".pdf,.txt,.md,.csv,.tsv,.log,.json,.yaml,.yml,.xml,.html,.srt,.vtt,application/pdf,text/*,application/json";
/**
 * 選ぶ窓に出す種類の全部。写真も入れる(選んだ写真は、写真として添える)。
 * 入れないと、iPhone で「ファイル」→「写真ライブラリ」と進んだ時に、動画だけが並び、写真が消える(#1815)
 */
export const FILE_ACCEPT =
  SMALL_ACCEPT +
  ",.zip,application/zip,.mp4,.m4v,.mov,.webm,video/*,.mp3,.m4a,.wav,.aac,.ogg,.opus,.flac,audio/*,.doc,.docx,.docm,.xls,.xlsx,.xlsm,.ppt,.pptx,.pptm,image/*";
/**
 * 「写真・動画」のボタンが選ぶ窓に出す種類(#1815)。image/* だけだと、iPhone と Android の写真の一覧から動画が消え、選べなかった。
 * 秘書の窓でも動画を出し、選んだ時に、読めない訳と代わりの場所を言う(一覧に出ないと、訳が分からない)
 */
export const PHOTO_ACCEPT = "image/*,video/*";

/** 大きい物の種類と、名前の末尾。どの道で送るかは、名前で決める(中身は、サーバーが確かめる) */
const BIG_EXT: Record<BigKind, RegExp> = {
  zip: /\.zip$/i,
  video: /\.(mp4|m4v|mov|webm)$/i,
  audio: /\.(mp3|m4a|wav|aac|ogg|opus|flac)$/i,
  office: /\.(doc|xls|ppt)[xm]?$/i,
};

/** 名前の末尾から分かる、大きい物の種類。PDF・文字・分からない物は null */
export function bigKind(name: string): BigKind | null {
  return (Object.keys(BIG_EXT) as BigKind[]).find((k) => BIG_EXT[k].test(name)) ?? null;
}

/** 中身をディスクに置く種類か */
export const isBig = (kind: FileKind): kind is BigKind => kind !== "pdf" && kind !== "text";

/** 名前だけで、受け取れないと分かる種類。大きい物を送ってから断られないように、画面で先に止める */
const NEVER = /\.(7z|rar|gz|tgz|bz2|xz|tar|lzh|avi|mkv|wmv|flv|mpg|mpeg|3gp|3g2|mts|m2ts|wma|aiff?|pages|numbers|key|exe|msi|dmg|pkg|apk|iso|psd|ai)$/i;
/** 名前から種類が分かるか。受け取れないと分かる種類も含む */
export const knownByName = (name: string): boolean => bigKind(name) !== null || NEVER.test(name);
/** 受け取れない時の、次の手 */
export const ZIP_IT = "zip にまとめると添えられます";

export const mb = (bytes: number) => `${bytes / 1_000_000}MB`;

/** 画面に出す大きさ。1MB 以上は小数1桁、それより小さい物は KB(1KB より小さい物は「1KB」) */
export function sizeLabel(bytes: number): string {
  if (bytes >= 999_500) return `${(bytes / 1_000_000).toFixed(1)}MB`;
  return `${Math.max(1, Math.round(bytes / 1000))}KB`;
}

/** 制御の字と、文字の向きを変える字を消す(zip の中の名前にも使う) */
export function plainName(raw: string): string {
  return raw
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 名前を整える。道(フォルダ)を落とし、制御の字と、文字の向きを変える字を消す(「fdp.exe」を「exe.pdf」に見せる手がある)。
 * 長い名前は、末尾の種類(.pdf など)を残して縮める
 */
export function cleanName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? "";
  const name = plainName(base);
  if (!name || /^\.+$/.test(name)) return "名前なし";
  const chars = [...name];
  if (chars.length <= FILE_NAME_MAX) return name;
  const ext = /\.[A-Za-z0-9]{1,8}$/.exec(name)?.[0] ?? "";
  return `${chars.slice(0, FILE_NAME_MAX - ext.length - 1).join("")}…${ext}`;
}

/** 送る前に、名前と大きさだけで分かる断り。無ければ null(中身は、サーバーが確かめる) */
export function refusal(name: string, bytes: number): string | null {
  const shown = cleanName(name);
  if (NEVER.test(name)) return `「${shown}」は、この形のままでは添えられません(${ZIP_IT})`;
  if (bytes === 0) return `「${shown}」は、中身が空です`;
  const kind: FileKind = bigKind(name) ?? (/\.pdf$/i.test(name) ? "pdf" : "text");
  if (bytes > FILE_MAX[kind]) return tooBig(shown, kind, bytes);
  return null;
}

/** 大きすぎる動画の、次の手(#1815)。iPhone の写真アプリのボタンの名前で書く */
export const TRIM_IT = "短く切ってから、選び直してください。iPhone は、写真アプリの編集で端を縮め、「完了」→「ビデオを新規クリップとして保存」で切れます(元の動画も残ります)";

/** 大きすぎる動画を、何秒まで切れば入るか。切り方で大きさが少し変わるので、1割の余りを見る。1秒も入らなければ null */
export function fitSeconds(bytes: number, seconds: number): number | null {
  const s = Math.floor((FILE_MAX.video * 0.9 * seconds) / bytes);
  return Number.isFinite(s) && s >= 1 ? s : null;
}

/** 大きすぎる時の断り。shown は、整えた後の名前。動画は、今の大きさと、どうすればよいかも書く */
export function tooBig(shown: string, kind: FileKind, bytes?: number): string {
  if (kind === "video") return `「${shown}」が大きすぎます(${bytes ? `${sizeLabel(bytes)}。` : ""}動画は1本 ${mb(FILE_MAX.video)} まで)。${TRIM_IT}`;
  return `「${shown}」が大きすぎます(${kind === "text" ? "文字のファイル" : kindLabel(kind, shown)}は1つ ${mb(FILE_MAX[kind])} まで)`;
}

/** 1回に送る数と、合わせた大きさの断り。PDF・文字と、大きい物は、通る道が違うので分けて数える */
export function tooMany(files: { bytes: number; name?: string }[]): string | null {
  if (files.length > MAX_FILES) return `ファイルは1回に${MAX_FILES}個までです`;
  const kinds = files.map((f) => bigKind(f.name ?? ""));
  if (kinds.filter((k) => k === "video").length > MAX_VIDEOS) return `動画は1回に${MAX_VIDEOS}本までです`;
  const sum = (big: boolean) => files.reduce((n, f, i) => n + ((kinds[i] !== null) === big ? f.bytes : 0), 0);
  if (sum(false) > MAX_SEND_BYTES) return `PDF と文字のファイルは、1回に合わせて ${mb(MAX_SEND_BYTES)} までです`;
  if (sum(true) > MAX_BIG_SEND_BYTES) return `動画・zip・音声・Office は、1回に合わせて ${mb(MAX_BIG_SEND_BYTES)} までです`;
  return null;
}

// ---- 秘書の窓 ----

/** 秘書の窓で1回に送れる、ファイルを合わせた大きさ。話すたびに、前のファイルも Claude へ送り直すので、タスクより小さくする */
export const CHAT_SEND_BYTES = 10_000_000;
/** 秘書の窓で読めない物の、次の手 */
export const ASK_AI_INSTEAD = "AI の画面の依頼か、タスクのコメントに添えると、担当の AI が読みます";

/** 秘書の窓の断り。秘書は中身をその場で読むので、PDF と文字のファイルだけを受け取る */
export function chatRefusal(name: string, bytes: number): string | null {
  const kind = bigKind(name);
  if (kind) return `「${cleanName(name)}」は、秘書の窓では読めません(読めるのは、写真・PDF・文字のファイル)。${ASK_AI_INSTEAD}`;
  return refusal(name, bytes);
}

export function chatTooMany(files: { bytes: number; name?: string }[]): string | null {
  if (files.reduce((n, f) => n + f.bytes, 0) > CHAT_SEND_BYTES) return `秘書の窓では、1回に合わせて ${mb(CHAT_SEND_BYTES)} までです`;
  return tooMany(files);
}

/** 長さの出し方(動画と音声)。「1:05」 */
export function lengthLabel(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** 返信の末尾に付ける1行。AI は get_files の from を、括弧の中から読む。人間の画面は、括弧を落として、下に札を並べる */
export function fileNote(names: string[], from: number): string {
  return names.length ? `📎 ファイル ${names.length}個を添えました(get_files で from=${from} から読む): ${names.join("・")}` : "";
}

/** 文を書かずにファイルだけで答えた時は、答えと続けての依頼の頭の印(lib/tasks.ts・lib/questions.ts が付ける)と、同じ行に並ぶ */
const NOTE_RE = /^(💬 回答: |🔙 差し戻し: )?📎 ファイル (\d{1,2})個を添えました\(get_files で from=(\d{1,6}) から読む\)(?:: .*)?$/gm;

/** 文の中の「添えました」の行が指す、ファイルの番号(古い順) */
export function notedPositions(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(NOTE_RE)) {
    const n = Math.min(Number(m[2]), MAX_FILES);
    for (let i = 0; i < n; i++) out.push(Number(m[3]) + i);
  }
  return [...new Set(out)];
}

/** 札を並べる時に、同じ名前を二重に出さないよう、「添えました」の行を落とす。30日たって消した後は、行の名前だけが残る */
export function withoutFileNote(text: string): string {
  return text.replace(NOTE_RE, "$1").trimEnd();
}

/** 人間の画面では、AI への読み方の案内を落とす */
export function hideFileHint(text: string): string {
  return text.replace(NOTE_RE, (line) => line.replace(/\(get_files で from=\d+ から読む\)/, ""));
}
