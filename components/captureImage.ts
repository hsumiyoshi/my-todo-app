/**
 * 写真の取り込み(#239)で、送る前に写真を縮めて区切る。
 * AI(Claude)は長辺の大きい画像を縮めてから読むので、長いスクショをそのまま送ると文字がつぶれる。
 * 幅を最大 1280px に縮め、縦長の物は高さ 1600px ごとに区切る(境目の行が切れないよう少し重ねる)
 */
export const MAX_WIDTH = 1280;
export const MAX_SLICE_HEIGHT = 1600;
/** 区切りの重なり。境目の1行が両方に入る */
export const SLICE_OVERLAP = 48;
/** 最後の切れ端がこれより低ければ、前の区切りにつなげる(数十pxだけの画像を作らない) */
export const MIN_LAST_SLICE = 300;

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

async function decode(file: Blob): Promise<{ source: CanvasImageSource; width: number; height: number; close: () => void }> {
  try {
    const bmp = await createImageBitmap(file);
    return { source: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() };
  } catch {
    // createImageBitmap で読めない形式(古い Safari など)は img で読む
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => {} };
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

/** 1枚の写真を、縮めて区切った JPEG にする。読めない形式なら投げる */
export async function prepareImage(file: Blob, name = "photo"): Promise<PreparedImage[]> {
  const src = await decode(file);
  try {
    const plan = slicePlan(src.width, src.height);
    const scale = plan.width / src.width;
    const out: PreparedImage[] = [];
    for (const [i, s] of plan.slices.entries()) {
      const canvas = document.createElement("canvas");
      canvas.width = plan.width;
      canvas.height = s.height;
      const ctx = canvas.getContext("2d")!;
      // 透過の PNG(スクショ)を白地にする。JPEG では透過が黒になる
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(src.source, 0, s.y / scale, src.width, s.height / scale, 0, 0, plan.width, s.height);
      const blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("画像を作れませんでした"))), "image/jpeg", 0.85)
      );
      out.push({ blob, url: URL.createObjectURL(blob), width: plan.width, height: s.height, part: i + 1, parts: plan.slices.length, name });
    }
    return out;
  } finally {
    src.close();
  }
}
