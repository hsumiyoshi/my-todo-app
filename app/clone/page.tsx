import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import Shell from "@/components/Shell";
import CloneView from "@/components/CloneView";

export const dynamic = "force-dynamic";

/** 秘書の画面(#1261 のクローン。#1371 で秘書にまとめ、#1486 で上を「あなたの番」にして残りを畳んだ)。決めるのはあなた */
export default async function ClonePage() {
  if (!(await isUiAuthenticated())) redirect("/login");
  return (
    <Shell>
      <CloneView />
    </Shell>
  );
}
