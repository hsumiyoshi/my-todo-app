import { NextResponse } from "next/server";

/**
 * 同じ送りを2回受けても、1回だけ残す(#1794)。
 *
 * 電波が細いと、届いた後に返事だけが切れる事がある。画面には「切れた」としか見えないので、人間はもう一度押す。
 * ファイルを添えた送りは長くかかり、切れやすい。同じコメントやタスクが、ファイルごと2つできていた。
 * 画面は、1つの送りに番号を付ける(sendId。押し直しても同じ)。中身を直して押し直した時は、後ろの回数だけを増やす。
 * ここでは番号ごとに返事を1日覚え、同じ番号には前の返事を返す。メモリに置くので、アプリを入れ替えると忘れる
 */
export interface SentBefore extends Record<string, unknown> {
  already: true;
  /** 前に届いたのが、今の中身と同じか。false なら、直した分はまだ届いていない */
  same: boolean;
}

type Body = Record<string, unknown>;

interface Kept {
  at: number;
  round: number;
  /** 受けている途中は、まだ決まらない。断った時は null */
  body: Promise<Body | null>;
}

const KEEP_MS = 86_400_000;
const MAX_KEPT = 100;
const g = globalThis as unknown as { __sentOnce?: Map<string, Kept> };
const kept = () => (g.__sentOnce ??= new Map<string, Kept>());

/** "番号.回数" を分ける。形が違えば null(番号の無い送りは、今までどおり受ける) */
export function readSendId(v: unknown): { id: string; round: number } | null {
  const m = typeof v === "string" ? /^([A-Za-z0-9-]{8,50})\.(\d{1,6})$/.exec(v) : null;
  return m ? { id: m[1], round: Number(m[2]) } : null;
}

/** 前に届いていれば、その時の返事。受けている途中なら、終わるまで待つ */
export async function sentBefore(raw: unknown): Promise<SentBefore | null> {
  const s = readSendId(raw);
  if (!s) return null;
  for (let k = kept().get(s.id); k; k = kept().get(s.id)) {
    const body = await k.body;
    if (body) return { ...body, already: true, same: k.round === s.round };
    if (kept().get(s.id) === k) kept().delete(s.id);
  }
  return null;
}

/**
 * 受け始める。前に届いていれば before に前の返事。初めてなら、受け終えた時に settle を呼ぶ(断った時は null)。
 * 前の返事が無いと分かってから覚えるまでに、待ちを挟まない(同時に来た2つを、両方とも受けないように)
 */
export async function openSend(raw: unknown): Promise<{ before: SentBefore; settle?: undefined } | { before: null; settle: (body: Body | null) => void }> {
  const s = readSendId(raw);
  if (!s) return { before: null, settle: () => {} };
  const all = kept();
  while (all.has(s.id)) {
    const before = await sentBefore(raw);
    if (before) return { before };
  }
  const now = Date.now();
  // 古い順に並んでいる。日がたった物と、多すぎる分を忘れる
  for (const [id, k] of all) {
    if (now - k.at <= KEEP_MS && all.size < MAX_KEPT) break;
    all.delete(id);
  }
  let settle!: (body: Body | null) => void;
  all.set(s.id, { at: now, round: s.round, body: new Promise((r) => (settle = r)) });
  return { before: null, settle };
}

/** 受け口を包む。同じ番号の2回目には、run を動かさずに前の返事を返す */
export async function once(raw: unknown, run: () => NextResponse | Promise<NextResponse>): Promise<NextResponse> {
  const { before, settle } = await openSend(raw);
  if (before) return NextResponse.json(before);
  let body: Body | null = null;
  try {
    const res = await run();
    if (res.ok) body = (await res.clone().json()) as Body;
    return res;
  } finally {
    settle(body);
  }
}
