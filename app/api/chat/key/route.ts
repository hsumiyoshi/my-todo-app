import Anthropic from "@anthropic-ai/sdk";
import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { ValidationError } from "@/lib/tasks";
import { chatApiBase, chatKeyInfo, checkChatKey, clearChatKey, setChatKey } from "@/lib/chat/settings";
import { CHAT_MODEL } from "@/lib/chat/turn";

/**
 * 受付のチャット(#1156)の API の鍵を入れる({ key: "sk-ant-..." })・外す({ key: null })。人間だけ。
 * 入れる前に、その鍵で Opus 5.5 が使えるかを1回だけ確かめる(費用はかからない)。
 * 鍵の文字は返さない
 */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { key?: unknown } | null;
  if (!body || !("key" in body)) return NextResponse.json({ error: "key を送ってください" }, { status: 400 });
  if (body.key === null) return NextResponse.json({ key: clearChatKey() });
  let raw: string;
  try {
    raw = checkChatKey(body.key);
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
  let warning: string | null = null;
  try {
    await new Anthropic({ apiKey: raw, baseURL: chatApiBase(), timeout: 20_000, maxRetries: 1 }).models.retrieve(CHAT_MODEL);
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) return NextResponse.json({ error: "この鍵は使えませんでした。Claude Console で作った鍵を、もう一度貼ってください" }, { status: 400 });
    if (e instanceof Anthropic.NotFoundError || e instanceof Anthropic.PermissionDeniedError)
      return NextResponse.json({ error: "この鍵では Opus 5.5 を使えませんでした。Claude Console で鍵の組織を確かめてください" }, { status: 400 });
    warning = "鍵は入れました。ただ、Claude に届かず、使えるかを確かめられませんでした";
  }
  setChatKey(raw);
  return NextResponse.json({ key: chatKeyInfo(), warning });
}
