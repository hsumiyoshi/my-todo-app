import { NextRequest, NextResponse } from "next/server";
import { ValidationError } from "@/lib/tasks";
import { ingestKeyMatches, noteIntakeOk, noteIntakeRefused, receiveWithReason } from "@/lib/lifelog/store";

export const dynamic = "force-dynamic";

/** 1回の送りの上限(バイト)。Edge の拡張が1000件まとめても足りる */
const MAX_BODY = 2_000_000;

/** 鍵は X-Lifelog-Key か、Authorization: Bearer(Overland が使う)で受ける。どちらも記録庫の受け口専用の鍵で、ほかの口には使えない */
function keyOf(req: NextRequest): string | null {
  const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.get("authorization") ?? "");
  return req.headers.get("x-lifelog-key") ?? bearer?.[1] ?? null;
}

/** 断る。最後に断った時刻と理由を、送り手の設定に出す(断った送りはログに残らないため) */
function refuse(status: number, reason: string, error = reason) {
  noteIntakeRefused(status, reason);
  return NextResponse.json({ error }, { status });
}

/**
 * 記録庫(#406)の受け口。iPhone のショートカット・Overland・Edge の拡張が、鍵を見出しに入れて送る。
 * 送り方は docs/LIFELOG.md。鍵は /lifelog の画面(人間だけ)に出す。
 * 平文(http)の送りは断る。fly は http を https へ回すが、回す設定が外れても鍵と位置を平文で受けないため。
 * fly の上(FLY_APP_NAME がある)では、前に立つ proxy が x-forwarded-proto を必ず付ける。
 * 手元のサーバーは Next が http と付けるので、fly の上でだけ確かめる
 */
export async function POST(req: NextRequest) {
  if (process.env.FLY_APP_NAME && req.headers.get("x-forwarded-proto") !== "https") return refuse(403, "http で届いた", "https で送ってください");
  if (!ingestKeyMatches(keyOf(req))) return refuse(401, "鍵が違う", "unauthorized");
  const raw = await req.text();
  if (raw.length > MAX_BODY) return refuse(413, "大きすぎる(2MBまで)", "too large");
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return refuse(400, "JSON が読めない", "JSON が読めません");
  }
  try {
    const { result: r, skipReason } = receiveWithReason(body);
    noteIntakeOk({ ...r, ...(skipReason ? { skipReason } : {}) });
    // Overland は result が ok の返事を受けるまで、同じ点を送り直す
    return NextResponse.json({ result: "ok", ...r });
  } catch (e) {
    if (e instanceof ValidationError) return refuse(400, e.message);
    noteIntakeRefused(500, "受け口の失敗");
    throw e;
  }
}
