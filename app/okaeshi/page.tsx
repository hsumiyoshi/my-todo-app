import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import Shell from "@/components/Shell";
import OkaeshiView from "@/components/OkaeshiView";

export const dynamic = "force-dynamic";

/** お返し帳(#382)。タスクとは別の区画(lib/okaeshi) */
export default async function OkaeshiPage() {
  if (!(await isUiAuthenticated())) redirect("/login");
  return (
    <Shell>
      <OkaeshiView />
    </Shell>
  );
}
