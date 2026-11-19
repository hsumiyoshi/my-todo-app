import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import Shell from "@/components/Shell";
import GlossaryView from "@/components/GlossaryView";

export const dynamic = "force-dynamic";

/** 言葉の表(#766)。AI が同じ意味で言葉を使うための表を、人間が承認する・直す */
export default async function GlossaryPage() {
  if (!(await isUiAuthenticated())) redirect("/login");
  return (
    <Shell>
      <GlossaryView />
    </Shell>
  );
}
