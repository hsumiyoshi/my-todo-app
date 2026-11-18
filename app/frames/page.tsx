import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import Shell from "@/components/Shell";
import FramesView from "@/components/FramesView";

export const dynamic = "force-dynamic";

/** テーマの設定(#640。#751 で「テーマの枠」から呼び直した)。テーマのページの上と下・ホームの「いまの枠」のカードから開く */
export default async function FramesPage() {
  if (!(await isUiAuthenticated())) redirect("/login");
  return (
    <Shell>
      <FramesView />
    </Shell>
  );
}
