import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { deliveryErrorText, pushEnabled, sendPushDetailed } from "@/lib/push";

/**
 * 試しに通知を送る(#1122)。届け先ごとに、届いたか・断られた理由を返す。「守り」の画面のボタンから呼ぶ。
 * 人間だけ(鍵を持つAIが、人間の端末へ好きな時に通知を鳴らせないように。#329)
 */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  if (!pushEnabled()) return NextResponse.json({ error: "通知はサーバー未設定です" }, { status: 503 });
  const results = await sendPushDetailed({
    title: "my-todo: 通知のテスト",
    body: "この通知が見えていれば、この端末に届いています",
    url: "/security",
    tag: "push-test",
  });
  return NextResponse.json({
    results: results.map((r) => ({
      host: r.host,
      ok: r.ok,
      removed: r.removed,
      text: r.ok ? "届け先が受け取りました" : deliveryErrorText(r.status ?? "network"),
    })),
  });
}
