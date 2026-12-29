import { NextRequest } from "next/server";
import { answer, humanOnly } from "@/lib/favor/http";
import { favorIntake, favorKey, rotateFavorKey } from "@/lib/favor/store";

export const dynamic = "force-dynamic";

/** ショートカットに書く鍵(#1826)と、受け口の様子。人間の画面だけ */
export async function GET(req: NextRequest) {
  return humanOnly(req) ?? answer(() => ({ key: favorKey(), intake: favorIntake() }));
}

/** 鍵を作り直す(前の鍵で送られた物は断る) */
export async function POST(req: NextRequest) {
  return humanOnly(req) ?? answer(() => ({ key: rotateFavorKey(), intake: favorIntake() }));
}
