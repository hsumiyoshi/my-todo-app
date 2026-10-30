import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import Shell from "@/components/Shell";
import VoiceView from "@/components/VoiceView";

export const dynamic = "force-dynamic";

/** 聞き取り(#398)。Omi アプリから届いた会話の全文と要約 */
export default async function VoicePage() {
  if (!(await isUiAuthenticated())) redirect("/login");
  return (
    <Shell>
      <VoiceView />
    </Shell>
  );
}
