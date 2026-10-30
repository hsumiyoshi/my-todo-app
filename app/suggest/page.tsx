import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import Shell from "@/components/Shell";
import SuggestView from "@/components/SuggestView";

export const dynamic = "force-dynamic";

/** AIのおすすめ(#401)。通知から開く画面 */
export default async function SuggestPage() {
  if (!(await isUiAuthenticated())) redirect("/login");
  return (
    <Shell>
      <SuggestView />
    </Shell>
  );
}
