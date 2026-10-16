import { NextResponse } from "next/server";
import { ValidationError } from "./days";

/** 決まった形のエラーは 400、それ以外は 500 にする */
export function handleError(err: unknown) {
  if (err instanceof ValidationError) return NextResponse.json({ error: err.message }, { status: 400 });
  console.error(err);
  return NextResponse.json({ error: "うまくいきませんでした。もう一度試してください" }, { status: 500 });
}
