import { MAX_SCENES } from "@/lib/fileRules";
import { isSingleColor } from "./captureImage";

/**
 * 動画の場面の絵を、送る前に端末で作る(#1794)。AI は動画をそのまま見られないので、等しい間隔の絵を一緒に渡す。
 * サーバーで作らないのは、動画を開く道具が重く、メモリの空き(約250MB)に入らないため
 */

export interface Scenes {
  /** 動画の長さ(秒)。分からなければ undefined */
  seconds?: number;
  /** 絵の時刻(秒)と、JPEG */
  shots: { at: number; blob: Blob }[];
}

/** 絵の長い方の辺。画面の録画の字が読める大きさにする */
const LONG_SIDE = 1280;
/** 1つの動きを待つ長さと、全部を合わせた長さ。開けない動画で、送りを止めない */
const STEP_MS = 4_000;
const TOTAL_MS = 25_000;

/** 絵を取る時刻。頭と終わりは黒い事が多いので、等しく分けた真ん中を取る。短い動画は数を減らす */
export function sceneTimes(seconds: number, max = MAX_SCENES): number[] {
  if (!(seconds > 0) || !Number.isFinite(seconds)) return [];
  const n = Math.max(1, Math.min(max, Math.ceil(seconds)));
  return Array.from({ length: n }, (_, i) => Math.round(((i + 0.5) / n) * seconds * 10) / 10);
}

const wait = (v: HTMLVideoElement, event: string, start: () => void, ms = STEP_MS) =>
  new Promise<void>((resolve, reject) => {
    const done = (err?: Error) => {
      clearTimeout(timer);
      v.removeEventListener(event, ok);
      v.removeEventListener("error", bad);
      if (err) reject(err);
      else resolve();
    };
    const ok = () => done();
    const bad = () => done(new Error("この動画を開けませんでした"));
    const timer = setTimeout(() => done(new Error("時間切れ")), ms);
    v.addEventListener(event, ok);
    v.addEventListener("error", bad);
    start();
  });

/** 録画したばかりの webm は、長さが分からない(Infinity)。端まで送ると分かる */
async function lengthOf(v: HTMLVideoElement): Promise<number | undefined> {
  if (!Number.isFinite(v.duration)) await wait(v, "durationchange", () => (v.currentTime = 1e7)).catch(() => {});
  return Number.isFinite(v.duration) ? v.duration : undefined;
}

/** 動画の長さ(秒)だけを読む。開けなければ undefined */
export async function videoSeconds(file: Blob): Promise<number | undefined> {
  const url = URL.createObjectURL(file);
  const v = document.createElement("video");
  v.preload = "metadata";
  try {
    await wait(v, "loadedmetadata", () => {
      v.src = url;
      v.load();
    });
    return await lengthOf(v);
  } catch {
    return undefined;
  } finally {
    v.removeAttribute("src");
    v.load();
    URL.revokeObjectURL(url);
  }
}

/** 場面の絵を作る。作れない時は、絵の無いまま返す(動画は送れる) */
export async function videoScenes(file: Blob): Promise<Scenes> {
  const url = URL.createObjectURL(file);
  const v = document.createElement("video");
  v.muted = true;
  v.playsInline = true;
  v.preload = "auto";
  const shots: Scenes["shots"] = [];
  let seconds: number | undefined;
  const until = Date.now() + TOTAL_MS;
  try {
    await wait(v, "loadedmetadata", () => {
      v.src = url;
      v.load();
    });
    // iPhone は、動かすまで絵を読み込まない事がある。音を消したまま少しだけ動かして、止める
    if (v.readyState < 2) {
      await wait(v, "loadeddata", () => {}, 1_500).catch(() => wait(v, "loadeddata", () => void v.play().catch(() => {})).catch(() => {}));
      v.pause();
    }
    seconds = await lengthOf(v);
    const scale = Math.min(1, LONG_SIDE / Math.max(v.videoWidth, v.videoHeight, 1));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(v.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(v.videoHeight * scale));
    const g = canvas.getContext("2d", { willReadFrequently: true })!;
    let seen = false;
    for (const at of sceneTimes(seconds ?? 0)) {
      if (Date.now() > until || !v.videoWidth) break;
      await wait(v, "seeked", () => (v.currentTime = at));
      g.drawImage(v, 0, 0, canvas.width, canvas.height);
      if (!isSingleColor(g.getImageData(0, 0, canvas.width, canvas.height).data, 2, 7)) seen = true;
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.75));
      if (blob) shots.push({ at, blob });
    }
    // 全部が1色なら、絵を描けていない(iPhone で起きる事がある)。真っ黒な絵を AI に渡さない
    return { seconds, shots: seen ? shots : [] };
  } catch {
    return { seconds, shots: [] };
  } finally {
    v.removeAttribute("src");
    v.load();
    URL.revokeObjectURL(url);
  }
}
