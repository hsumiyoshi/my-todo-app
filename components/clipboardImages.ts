/**
 * 貼り付けた中から画像を拾う(#871。PC でスクショを貼っても添わない、と知らせがあった)。
 * 多くのブラウザは files に画像を入れる。items にだけ入れる物もあるので、両方を見る。
 * 画像を拾えなかった時は、何が届いたかを知らせる文を作る。届いた形が分かれば、直す所が分かる
 */

/** DataTransfer のうち、ここで読む所だけ(試験で作れるように) */
export interface ClipboardLike {
  files?: ArrayLike<File> | null;
  items?: ArrayLike<{ kind: string; type: string; getAsFile: () => File | null }> | null;
  types?: ArrayLike<string> | null;
  getData?: (type: string) => string;
}

/** 貼り付けた画像。files を先に見て、無ければ items から取り出す */
export function clipboardImages(dt: ClipboardLike | null | undefined): File[] {
  if (!dt) return [];
  const files = Array.from(dt.files ?? []).filter((f) => f.type.startsWith("image/"));
  if (files.length) return files;
  const out: File[] = [];
  for (const it of Array.from(dt.items ?? [])) {
    if (it.kind !== "file" || !it.type.startsWith("image/")) continue;
    const f = it.getAsFile();
    if (f) out.push(f);
  }
  return out;
}

/** 貼り付けた中の、画像でないファイル(#1794。フォルダでコピーした PDF など)。文だけの貼り付けは空 */
export function clipboardFiles(dt: ClipboardLike | null | undefined): File[] {
  return Array.from(dt?.files ?? []).filter((f) => !f.type.startsWith("image/"));
}

/** 画像のファイル名に見える1行(フォルダでコピーした画像の、名前だけが届く事がある) */
const IMAGE_NAME = /\.(png|jpe?g|gif|webp|hei[cf]|bmp|tiff?)$/i;

/**
 * 画像を拾えなかった貼り付けに出す文。ふつうの文の貼り付けには出さない(null)。
 * 画像のファイル名だけが届いた時と、文も画像も無かった時に出す
 */
export function pasteNotice(dt: ClipboardLike | null | undefined): string | null {
  if (!dt) return null;
  const text = (dt.getData?.("text/plain") ?? "").trim();
  const how = "「写真」のボタンから選んでください";
  if (text && !text.includes("\n") && IMAGE_NAME.test(text)) return `画像のファイル名だけが届き、画像は届きませんでした。${how}`;
  if (text) return null;
  const types = Array.from(dt.types ?? []);
  return `貼り付けた中に、画像が見つかりませんでした(届いた形: ${types.length ? types.join("・") : "なし"})。${how}`;
}
