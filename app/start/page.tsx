import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import Shell from "@/components/Shell";
import StartView from "@/components/StartView";

export const dynamic = "force-dynamic";

export default async function StartPage() {
  if (!(await isUiAuthenticated())) redirect("/login");
  return (
    <Shell>
      <StartView />
    </Shell>
  );
}
