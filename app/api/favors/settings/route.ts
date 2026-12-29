import { NextRequest } from "next/server";
import { answer, humanOnly } from "@/lib/favor/http";
import { favorIntake, favorKey, rotateFavorKey, setTalk, talkSetting } from "@/lib/favor/store";

export const dynamic = "force-dynamic";

/** ショートカットに書く鍵(#1826)と、受け口の様子。人間の画面だけ */
export async function GET(req: NextRequest) {
  return humanOnly(req) ?? answer(() => ({ key: favorKey(), intake: favorIntake(), talk: talkSetting() }));
}

/** 鍵を作り直す(前の鍵で送られた物は断る)。{ talk: true / false } を送った時は、会話の中の頼み事を拾う設定だけを変える */
export async function POST(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  return answer(async () => {
    const { talk } = (await req.json().catch(() => ({}))) as { talk?: unknown };
    if (typeof talk === "boolean") setTalk(talk);
    return { key: typeof talk === "boolean" ? favorKey() : rotateFavorKey(), intake: favorIntake(), talk: talkSetting() };
  });
}
