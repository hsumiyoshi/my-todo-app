import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import Shell from "@/components/Shell";
import AiView from "@/components/AiView";

export const dynamic = "force-dynamic";

export default async function AiPage() {
  if (!(await isUiAuthenticated())) redirect("/login");
  return (
    <Shell>
      <AiView />
    </Shell>
  );
}
