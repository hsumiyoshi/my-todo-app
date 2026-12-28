import { UPLOAD_PIECE } from "@/lib/fileRules";

/**
 * 大きいファイル(#1794)を、少しずつ送る。電波が切れても、届いた所から続ける。
 * job は、送りかけの番号と、どこまで届いたか。もう一度「送る」を押した時に、続きから送れるように、呼ぶ側が持っておく
 */
export interface UploadJob {
  id: string | null;
  sent: number;
  /** 今の1切れの大きさ。無ければ UPLOAD_PIECE */
  piece?: number;
}

/**
 * 切れた時は、1切れを半分にして送り直す(ここまで)。電波が細いと、2MB は打ち切りまでに届かず、何度押しても進まなかった。
 * 速く届いたら、倍に戻していく
 */
const MIN_PIECE = 125_000;
const QUICK_MS = 5_000;

/** 1切れの打ち切りと、送り直すまでの間。電波が戻るのを少し待つ */
const PIECE_TIMEOUT_MS = 60_000;
const RETRY_MS = [1_000, 3_000, 8_000];

/** サーバーが断った時の文。送り直しても同じなので、待たずに出す */
export class UploadRefused extends Error {}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function call(url: string, init: RequestInit): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(PIECE_TIMEOUT_MS) });
  // サーバーの入れ替え中など。少し待って送り直す
  if (res.status >= 500) throw new Error(String(res.status));
  // 返事の途中で切れた時は、ここで投げて送り直す(読めないまま進むと、どこまで届いたか分からなくなる)
  const text = await res.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    // 途中の機械が返した、JSON でない断り。状態の番号だけを見る
  }
  return { status: res.status, json: (json ?? {}) as Record<string, unknown> };
}

const patiently = async <T>(run: () => Promise<T>, waits = RETRY_MS): Promise<T> => {
  for (let i = 0; ; i++) {
    try {
      return await run();
    } catch (err) {
      if (i >= waits.length) throw err;
      await sleep(waits[i]);
    }
  }
};

const refused = (r: { status: number; json: Record<string, unknown> }) => new UploadRefused(typeof r.json.error === "string" ? r.json.error : String(r.status));

export async function uploadFile(file: File, job: UploadJob, onSent: (bytes: number) => void, waits = RETRY_MS): Promise<string> {
  const start = async () => {
    const r = await patiently(() => call("/api/files/uploads", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: file.name, bytes: file.size }) }), waits);
    if (r.status !== 201 || typeof r.json.id !== "string") throw refused(r);
    job.id = r.json.id;
    job.sent = 0;
  };
  let again = false;
  if (!job.id) await start();
  while (job.sent < file.size) {
    const r = await patiently(async () => {
      const piece = job.piece ?? UPLOAD_PIECE;
      const began = Date.now();
      try {
        const got = await call(`/api/files/uploads/${job.id}?at=${job.sent}`, { method: "PUT", headers: { "content-type": "application/octet-stream" }, body: file.slice(job.sent, job.sent + piece) });
        if (Date.now() - began < QUICK_MS) job.piece = Math.min(UPLOAD_PIECE, piece * 2);
        return got;
      } catch (err) {
        job.piece = Math.max(MIN_PIECE, piece / 2);
        throw err;
      }
    }, waits);
    if ((r.status === 200 || r.status === 409) && typeof r.json.size === "number") {
      // 409 は、前の送りが届いていた時。サーバーの言う所から続ける
      job.sent = r.json.size;
      onSent(job.sent);
    } else if (r.status === 404 && !again) {
      // 送りかけのまま1日たって消えていた。初めから送る
      again = true;
      await start();
    } else throw refused(r);
  }
  return job.id!;
}
