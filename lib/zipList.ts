import { plainName } from "./fileRules";
import { readPart } from "./fileStore";

/**
 * zip の中の、名前と大きさの一覧(#1794)。中身は広げない。
 * 一覧は zip の末尾にまとまっているので、そこだけを読む。広げると何GB にもなる zip を渡されても、重くならない
 */

export interface ZipEntry {
  name: string;
  bytes: number;
}

export interface ZipList {
  /** 中のファイルの数(フォルダは数えない) */
  count: number;
  /** 広げた後の大きさの合計(zip に書かれた数) */
  bytes: number;
  /** パスワードが付いている */
  locked: boolean;
  /** 先頭から ZIP_SHOWN 個まで */
  entries: ZipEntry[];
}

/** 一覧に出す数 */
export const ZIP_SHOWN = 200;
/** 1つの名前(フォルダの道を含む)の長さの上限 */
const NAME_MAX = 200;
/** 一覧の部分の上限。これより長い物は、一覧を作らない */
const DIR_MAX = 8_000_000;

/** 名前の字。印があれば UTF-8。無ければ、Windows の日本語の zip は Shift_JIS のことがある */
function nameOf(raw: Buffer, utf8: boolean): string {
  for (const enc of utf8 ? ["utf-8"] : ["utf-8", "shift_jis"]) {
    try {
      return new TextDecoder(enc, { fatal: true }).decode(raw);
    } catch {
      // 次の読み方を試す
    }
  }
  return raw.toString("latin1");
}

interface RawEntry {
  raw: Buffer;
  bytes: number;
  flags: number;
}

/** 一覧の部分を、頭から1つずつ見せる。zip として読めなければ false */
function eachEntry(path: string, size: number, see: (e: RawEntry) => void): boolean {
  // 末尾の印(22バイト)の後ろに、最大65,535バイトの覚え書きが付く
  const tailLen = Math.min(size, 65_557);
  const tail = readPart(path, size - tailLen, tailLen);
  let end = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) return false;
  const dirLen = tail.readUInt32LE(end + 12);
  const dirAt = tail.readUInt32LE(end + 16);
  if (dirLen > DIR_MAX || dirAt + dirLen > size) return false;
  const dir = readPart(path, dirAt, dirLen);
  for (let i = 0; i + 46 <= dir.length && dir.readUInt32LE(i) === 0x02014b50; ) {
    const flags = dir.readUInt16LE(i + 8);
    const bytes = dir.readUInt32LE(i + 24);
    const [n, extra, note] = [dir.readUInt16LE(i + 28), dir.readUInt16LE(i + 30), dir.readUInt16LE(i + 32)];
    const raw = dir.subarray(i + 46, i + 46 + n);
    i += 46 + n + extra + note;
    // フォルダの名前は「/」で終わる
    if (raw.at(-1) !== 0x2f) see({ raw, bytes, flags });
  }
  return true;
}

/** 一覧を読む。zip として読めなければ null */
export function listZip(path: string, size: number): ZipList | null {
  const out: ZipList = { count: 0, bytes: 0, locked: false, entries: [] };
  const ok = eachEntry(path, size, ({ raw, bytes, flags }) => {
    out.count++;
    out.bytes += bytes;
    if (flags & 1) out.locked = true;
    // 名前を文字に直すのは、一覧に出す分だけ(中に何万個もある zip で、サーバーを止めない)
    if (out.entries.length < ZIP_SHOWN) out.entries.push({ name: [...plainName(nameOf(raw, (flags & 0x800) !== 0))].slice(0, NAME_MAX).join(""), bytes });
  });
  return ok ? out : null;
}

/** その名前のファイルが入っているか。一覧に出す数で止めない(大きい資料では、決まった名前が何百個も後ろにある事がある) */
export function zipHas(path: string, size: number, name: string): boolean {
  const want = Buffer.from(name);
  let found = false;
  eachEntry(path, size, ({ raw }) => (found ||= raw.equals(want)));
  return found;
}
