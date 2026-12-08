import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import Shell from "@/components/Shell";
import AiChangesView from "@/components/AiChangesView";

export const dynamic = "force-dynamic";

/** AI が変えた物(#1227)。AI が人間のタスクと日の注記に、足した・変えた・消した物 */
export default async function AiChangesPage() {
  if (!(await isUiAuthenticated())) redirect("/login");
  return (
    <Shell>
      <AiChangesView />
    </Shell>
  );
}
