import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import Shell from "@/components/Shell";
import ReferenceView from "@/components/ReferenceView";

export const dynamic = "force-dynamic";

export default async function ReferencePage() {
  if (!(await isUiAuthenticated())) redirect("/login");
  return (
    <Shell>
      <ReferenceView />
    </Shell>
  );
}
