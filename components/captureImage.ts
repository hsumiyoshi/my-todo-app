/**
 * 写真の取り込み(#239)で、送る前に写真を縮めて区切る。
 * AI(Claude)は長辺の大きい画像を縮めてから読むので、長いスクショをそのまま送ると文字がつぶれる。
 * 幅を最大 1280px に縮め、画面1枚分より長い物は高さ 1600px ごとに区切る(境目の行が切れないよう少し重ねる)
 */
export const MAX_WIDTH = 1280;
export const MAX_SLICE_HEIGHT = 1600;
/** 区切りの重なり。境目の1行が両方に入る */
export const SLICE_OVERLAP = 48;
/** 最後の切れ端がこれより低ければ、前の区切りにつなげる(数十pxだけの画像を作らない) */
export const MIN_LAST_SLICE = 300;
/**
 * 高さが幅のこの倍までなら区切らない。スマホの画面1枚分のスクショ(縦横比 2.2 前後)はそのまま送る。
 * 1枚選んだのに2枚に見えて分かりにくかった(#243)。画面1枚分なら、縮めて読まれても文字は読める
 */
export const SINGLE_MAX_RATIO = 2.3;

export interface SlicePlan {
  /** 縮めた後の幅と高さ */
  width: number;
  height: number;
  /** 縮めた後の画像の、区切りの上端と高さ */
  slices: { y: number; height: number }[];
}

export function slicePlan(srcWidth: number, srcHeight: number): SlicePlan {
  const scale = Math.min(1, MAX_WIDTH / srcWidth);
  const width = Math.max(1, Math.round(srcWidth * scale));
  const height = Math.max(1, Math.round(srcHeight * scale));
  if (height <= width * SINGLE_MAX_RATIO) return { width, height, slices: [{ y: 0, height }] };
  const slices: SlicePlan["slices"] = [];
  for (let y = 0; y < height; y += MAX_SLICE_HEIGHT - SLICE_OVERLAP) {
    const h = Math.min(MAX_SLICE_HEIGHT, height - y);
    slices.push({ y, height: h });
    if (y + h >= height) break;
  }
  const last = slices.at(-1)!;
  if (slices.length > 1 && last.height < MIN_LAST_SLICE) {
    slices.pop();
    const prev = slices.at(-1)!;
    prev.height = height - prev.y;
  }
  return { width, height, slices };
}

export interface PreparedImage {
  blob: Blob;
  url: string;
  width: number;
  height: number;
  /** 区切った時の番号(1始まり)と数。区切っていなければ 1/1 */
  part: number;
  parts: number;
  name: string;
}

/**
 * 縮めた結果が1色だけだった(写真を描けず、白い下地だけが残った)時に投げる(#348)。
 * info は元の写真の形式と大きさ(「image/jpeg・5712×4284」)。知らせる文に添え、原因を追えるようにする
 */
export class BlankImageError extends Error {
  constructor(readonly info: string) {
    super(`写真を描けませんでした(${info})`);
  }
}

/**
 * 画素(RGBA の並び)が、ほぼ1色だけか(#348)。読めなかった写真は、白い下地だけの画像になる。
 * 紙や画面を撮った写真は、白い所が多くても文字や色むらがあるので1色にはならない。step 画素ごとに見る
 */
export function isSingleColor(data: ArrayLike<number>, tolerance = 2, step = 1): boolean {
  if (data.length < 4) return true;
  const [r, g, b] = [data[0], data[1], data[2]];
  for (let i = 0; i + 2 < data.length; i += 4 * step) {
    if (Math.abs(data[i] - r) > tolerance || Math.abs(data[i + 1] - g) > tolerance || Math.abs(data[i + 2] - b) > tolerance) return false;
  }
  return true;
}

interface Decoded {
  source: CanvasImageSource;
  width: number;
  height: number;
  close: () => void;
}

const viaBitmap = async (file: Blob, size?: { width: number; height: number }): Promise<Decoded> => {
  const bmp = size ? await createImageBitmap(file, { resizeWidth: size.width, resizeHeight: size.height, resizeQuality: "high" }) : await createImageBitmap(file);
  return { source: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() };
};

/**
 * img で読む。URL は描き終わるまで残す。読み込みの直後に URL を消すと、
 * 大きな写真では描く時に中身が無く、白い下地だけが残ることがある(#348)
 */
const viaImage = async (file: Blob): Promise<Decoded> => {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => URL.revokeObjectURL(url) };
  } catch (e) {
    URL.revokeObjectURL(url);
    throw e;
  }
};

/** 区切りごとに、白地に写真を描く。src は元の大きさでも、縮めて読んだ物でもよい */
function draw(src: Decoded, plan: SlicePlan): HTMLCanvasElement[] {
  const scale = plan.width / src.width;
  return plan.slices.map((s) => {
    const canvas = document.createElement("canvas");
    canvas.width = plan.width;
    canvas.height = s.height;
    const ctx = canvas.getContext("2d")!;
    // 透過の PNG(スクショ)を白地にする。JPEG では透過が黒になる
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(src.source, 0, s.y / scale, src.width, s.height / scale, 0, 0, plan.width, s.height);
    return canvas;
  });
}

/** 描いた区切りが全部1色なら、写真を描けていない */
const blank = (canvases: HTMLCanvasElement[]) =>
  canvases.every((c) => isSingleColor(c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data, 2, 3));

/**
 * 1枚の写真を、縮めて区切った JPEG にする。読めない形式なら投げる。
 * 描いた結果が1色だけなら、読み方を替えて描き直す(縮めて読む → img で読む)。
 * どの読み方でも1色なら BlankImageError を投げ、送らない(#348。iPhone の写真が真っ白で届いた)
 */
export async function prepareImage(file: Blob, name = "photo"): Promise<PreparedImage[]> {
  let first: Decoded;
  let firstIsBitmap = true;
  try {
    first = await viaBitmap(file);
  } catch {
    // createImageBitmap で読めない形式(古い Safari など)は img で読む
    first = await viaImage(file);
    firstIsBitmap = false;
  }
  const plan = slicePlan(first.width, first.height);
  const info = `${file.type || "形式不明"}・${first.width}×${first.height}`;
  const retries: (() => Promise<Decoded>)[] = [() => viaBitmap(file, { width: plan.width, height: plan.height }), ...(firstIsBitmap ? [() => viaImage(file)] : [])];
  let canvases: HTMLCanvasElement[] | null = null;
  for (const next of [async () => first, ...retries]) {
    let src: Decoded;
    try {
      src = await next();
    } catch {
      continue;
    }
    try {
      const drawn = draw(src, plan);
      if (!blank(drawn)) {
        canvases = drawn;
        break;
      }
    } finally {
      src.close();
    }
  }
  if (!canvases) throw new BlankImageError(info);
  const out: PreparedImage[] = [];
  for (const [i, canvas] of canvases.entries()) {
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("画像を作れませんでした"))), "image/jpeg", 0.85)
    );
    out.push({ blob, url: URL.createObjectURL(blob), width: canvas.width, height: canvas.height, part: i + 1, parts: canvases.length, name });
  }
  return out;
}
