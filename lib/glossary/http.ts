import { NextResponse } from "next/server";
import { GlossaryInputError } from "./store";

/** 言葉の表(#766)の API が共通に使う返し方 */
export const HUMAN_ONLY = "言葉の表を承認する・直す・消すのは、人間だけです(AI は glossary_propose で案を出します)";

export function glossaryError(err: unknown) {
  if (err instanceof GlossaryInputError) return NextResponse.json({ error: err.message }, { status: 400 });
  throw err;
}
