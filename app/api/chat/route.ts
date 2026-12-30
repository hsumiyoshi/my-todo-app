import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { ASK_AI_INSTEAD, chatRefusal, CHAT_PHOTOS } from "@/lib/fileRules";
import { readPhotoForm } from "@/lib/photoForm";
import { openSend } from "@/lib/sentOnce";
import { ValidationError } from "@/lib/tasks";
import { chatState } from "@/lib/chat/state";
import { leadSoon } from "@/lib/chat/leadSoon";
import { postGrowthLines } from "@/lib/clone/growth";
import { ChatBusyError, ChatStoppedError, runChatTurn, type ChatEvent } from "@/lib/chat/turn";

export const dynamic = "force-dynamic";

/**
 * 秘書の窓(#1156 の受付のチャット。#1371 で秘書にまとめた)。人間の画面だけが使う(AI の鍵は断る)。
 * GET: 今の話・札・今月の費用・鍵の有無・書いている途中の返事
 */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  // 育ちの1行(#1371)。合った割合が上がった週と、新しく任された種類を、窓を開いた時に出す(まだ出していない物だけ)
  // 出せなくても、窓は読めるようにする(毎時の仕事と同じく、記録だけ残す)
  try {
    postGrowthLines();
  } catch (e) {
    console.error("growth: post failed", e instanceof Error ? e.message : e);
  }
  // 声の会話の、まだ仕切っていない要約(#1837)。窓で待っている人がいるので、短い間で始める
  leadSoon(new Date(), true);
  return NextResponse.json(chatState());
}

/** 書いている間も、途中の機器に切られないよう、この間隔で空の行を送る */
const PING_MS = 10_000;

/**
 * POST { text }: 話しかける。写真(#1177)や PDF・文字のファイル(#1794)を添える時は multipart/form-data で送る
 * (頼む欄と同じ形。lib/photoForm.ts)。受け付けたら、返事を Server-Sent Events で流す
 * (start → delta・tool・proposal・notice → done か error)。
 * 受け付けられない時(空・鍵なし・上限・前の返事を書いている)は、JSON の誤りで返す。
 * sendId(送りの番号)が前に届いた物と同じなら、返事を流さずに JSON の { already: true, same } を返す
 */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const photo = await readPhotoForm(req).catch((err) =>
    err instanceof ValidationError ? NextResponse.json({ error: err.message }, { status: 413 }) : NextResponse.json({ error: "添えた物を読めませんでした。送り直してください" }, { status: 400 })
  );
  if (photo instanceof NextResponse) return photo;
  // 動画や zip・多すぎる写真は、画面が先に断る。先に送り終えた物(uploads・photoUploads)で届いても、受け取らない
  const refusedBig = photo?.photoUploads.length
    ? `秘書の窓では、写真は1回に${CHAT_PHOTOS}枚までです`
    : photo?.big.map((f) => chatRefusal(f.name, f.bytes) ?? `「${f.name}」は、秘書の窓に送れませんでした。${ASK_AI_INSTEAD}`)[0];
  if (refusedBig) return NextResponse.json({ error: refusedBig }, { status: 400 });
  const body = photo
    ? { text: String(photo.form.get("text") ?? ""), sendId: photo.form.get("sendId") }
    : ((await req.json().catch(() => null)) as { text?: unknown; sendId?: unknown } | null);
  if (!body) return NextResponse.json({ error: "invalid json body" }, { status: 400 });
  // 返事が切れて、同じ発言がもう一度来た時は、受けた事だけを返す(#1794。lib/sentOnce.ts)
  const { before, settle } = await openSend(body.sendId);
  if (before) return NextResponse.json(before);

  const encoder = new TextEncoder();
  let ctrl: ReadableStreamDefaultController<Uint8Array> | null = null;
  let closed = false;
  const pending: string[] = [];
  const write = (s: string) => {
    if (closed) return;
    if (!ctrl) {
      pending.push(s);
      return;
    }
    try {
      ctrl.enqueue(encoder.encode(s));
    } catch {
      closed = true;
    }
  };
  const send = (e: ChatEvent) => write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
  let ping: ReturnType<typeof setInterval> | null = null;
  const finish = () => {
    if (ping) clearInterval(ping);
    if (closed) return;
    closed = true;
    try {
      ctrl?.close();
    } catch {
      // 画面が先に閉じた
    }
  };

  let onStart!: () => void;
  const started = new Promise<"started">((r) => (onStart = () => r("started")));
  const turn = runChatTurn(
    body.text,
    (e) => {
      send(e);
      if (e.type === "start") onStart();
    },
    new Date(),
    photo?.images ?? [],
    photo?.files ?? []
  );
  const first = await Promise.race([started, turn.then(() => "finished" as const, (err: unknown) => err)]);
  settle(first === "started" || first === "finished" ? { ok: true } : null);
  if (first !== "started" && first !== "finished") {
    const err = first;
    if (err instanceof ValidationError) return NextResponse.json({ error: err.message }, { status: 400 });
    if (err instanceof ChatBusyError) return NextResponse.json({ error: err.message }, { status: 409 });
    if (err instanceof ChatStoppedError) return NextResponse.json({ error: err.message }, { status: 503 });
    console.error("chat: turn failed before start", err);
    return NextResponse.json({ error: "受け付けられませんでした" }, { status: 500 });
  }
  turn
    .catch((err) => {
      console.error("chat: turn failed", err);
      send({ type: "error", message: "返事を受け取れませんでした。少し待ってから送ってください" });
    })
    .finally(finish);

  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      ctrl = c;
      for (const s of pending.splice(0)) c.enqueue(encoder.encode(s));
      ping = setInterval(() => write(": ping\n\n"), PING_MS);
      // 受け付けの前に終わっていたら(返事が無いまま止まった時)、ここで閉じる
      if (first === "finished") finish();
    },
    cancel() {
      // 画面を閉じても、返事は最後まで受け取って残す(runChatTurn は続く)
      closed = true;
      if (ping) clearInterval(ping);
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      // no-transform: 圧縮でまとめて送られないように(流すそばから届ける)
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
