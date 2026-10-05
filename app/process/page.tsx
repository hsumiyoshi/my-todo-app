import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import Shell from "@/components/Shell";
import InboxProcess from "@/components/InboxProcess";

export const dynamic = "force-dynamic";

export default async function ProcessPage() {
  if (!(await isUiAuthenticated())) redirect("/login");
  return (
    <Shell>
      <InboxProcess />
    </Shell>
  );
}
