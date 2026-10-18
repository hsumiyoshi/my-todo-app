import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

/** 検収の画面は AI の画面にまとめた(#268)。前の知らせ・ブックマークから来ても AI の画面へ送る */
export default function ReviewPage() {
  redirect("/ai");
}
