/**
 * 声の聞き取り(#1825)。録った音を OpenAI に渡して、文にする。音はどこにも残さない(文だけを画面に返す)。
 */
import { ValidationError } from "../tasks";
import { HEAR_USD_PER_MIN, recordSpeech, speechSpend } from "./cost";
import { speechHints } from "./hints";
import { speechApiBase, speechApiKey } from "./settings";

export const HEAR_MODEL = "gpt-transcribe";
/** 1回に送れる音の大きさ(口の上限は25MB。5分の声は、ふつう3MBほど) */
export const AUDIO_MAX_BYTES = 20 * 1024 * 1024;
const TIMEOUT_MS = 60_000;

/** 待てば直る・人間が直す、のどちらかで聞き取れない時。画面は録った音を持ったまま、訳を出す */
export class SpeechStoppedError extends Error {}

/** 音の種類と、口が読むファイルの名前。録る側(components/useMic.ts)が作る2種類と、試しの wav */
const NAMES: Record<string, string> = { "audio/webm": "voice.webm", "audio/mp4": "voice.mp4", "audio/wav": "voice.wav" };
export const audioName = (mime: string): string | null => NAMES[mime.split(";")[0].trim().toLowerCase()] ?? null;

const PROMPT = "個人のタスク管理のアプリで、本人が秘書に日本語で話している声。言いよどみは省いてよい。数字・日付・時刻は数字で書く。";

interface Heard {
  text?: unknown;
  usage?: { type?: string; seconds?: number };
}

function reason(status: number, code: string): string {
  if (status === 401) return "OpenAI の鍵が使えませんでした。鍵を確かめて、入れ直してください";
  if (status === 403) return "この鍵には、聞き取りの許可がありません。OpenAI の画面で、鍵の許可を確かめてください";
  if (/spend_limit_exceeded/.test(code)) return "OpenAI の画面で決めた月の上限に届いています。上限を上げるか、来月まで待ってください";
  if (/credit|insufficient_quota|billing/.test(code)) return "OpenAI の前払いの残りがありません。OpenAI の画面で足してください";
  if (status === 429 || status >= 500) return "OpenAI が混んでいます。少し待ってから、もう一度送ってください";
  if (status === 413) return "音が長すぎました。短く分けて話してください";
  return `聞き取れませんでした(${status})。もう一度送ってください`;
}

async function call(key: string, audio: { data: Buffer; mime: string }, hints: string[]): Promise<{ status: number; code: string; body: Heard }> {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(audio.data)], { type: audio.mime.split(";")[0] }), audioName(audio.mime)!);
  form.append("model", HEAR_MODEL);
  form.append("languages[]", "ja");
  form.append("response_format", "json");
  form.append("prompt", PROMPT);
  for (const h of hints) form.append("keywords[]", h);
  let res: Response;
  try {
    res = await fetch(`${speechApiBase()}/v1/audio/transcriptions`, { method: "POST", headers: { Authorization: `Bearer ${key}` }, body: form, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    console.error("speech: hearing failed", e instanceof Error ? e.name : "");
    throw new SpeechStoppedError("OpenAI につながりませんでした。少し待ってから、もう一度送ってください");
  }
  const body = (await res.json().catch(() => ({}))) as Heard & { error?: { code?: string | null; type?: string | null } };
  return { status: res.status, code: `${body.error?.code ?? ""} ${body.error?.type ?? ""}`.trim(), body };
}

/**
 * 音を文にする。ms は、画面が録った長さ。
 * 費用は、返った長さで数える。返らなければ、録った長さと、大きさから見た長さの長い方で数える(少なく数えない)
 */
export async function hearSpeech(audio: { data: Buffer; mime: string }, ms: number, now = new Date()): Promise<{ text: string }> {
  if (!audioName(audio.mime)) throw new ValidationError("この形の音は読めません");
  if (!audio.data.length) throw new ValidationError("音が届きませんでした。もう一度話してください");
  if (audio.data.length > AUDIO_MAX_BYTES) throw new ValidationError("音が長すぎます。短く分けて話してください");
  const key = speechApiKey();
  if (!key) throw new SpeechStoppedError("OpenAI の鍵がまだありません。マイクのボタンを押して、鍵を入れてください");
  const spend = speechSpend(now);
  if (spend.stopped) throw new SpeechStoppedError(`今月の声の上限(${spend.cap}ドル)に近いので止めています。来月の1日に戻ります。文字では話せます`);

  const hints = speechHints();
  let got = await call(key, audio, hints);
  // 先に渡す言葉の数や長さの上限は、文書に書かれていない。断られたら、言葉なしで1回だけやり直す
  if (got.status === 400 && hints.length) got = await call(key, audio, []);
  if (got.status !== 200) {
    console.error("speech: hearing refused", got.status, got.code);
    throw new SpeechStoppedError(reason(got.status, got.code));
  }
  const said = Number(got.body.usage?.seconds);
  const seconds = Number.isFinite(said) && said > 0 ? said : Math.max(Number.isFinite(ms) ? ms / 1000 : 0, audio.data.length / 32_000);
  recordSpeech({ at: now.toISOString(), kind: "hear", model: HEAR_MODEL, seconds, usd: (seconds / 60) * HEAR_USD_PER_MIN });
  return { text: typeof got.body.text === "string" ? got.body.text.trim() : "" };
}

/** 鍵で聞き取りが使えるかを、音の無い1秒で確かめる(費用は1円より小さい)。使えなければ訳を返す */
export async function tryHearing(key: string): Promise<{ ok: boolean; why: string | null; refused: boolean }> {
  try {
    const { status, code } = await call(key, { data: silentWav(), mime: "audio/wav" }, []);
    if (status === 200) return { ok: true, why: null, refused: false };
    return { ok: false, why: reason(status, code), refused: status === 401 || status === 403 };
  } catch (e) {
    return { ok: false, why: e instanceof Error ? e.message : null, refused: false };
  }
}

/** 音の無い1秒の wav(16kHz・16ビット・1本) */
export function silentWav(): Buffer {
  const n = 32_000;
  const b = Buffer.alloc(44 + n);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + n, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(16_000, 24);
  b.writeUInt32LE(32_000, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(n, 40);
  return b;
}
