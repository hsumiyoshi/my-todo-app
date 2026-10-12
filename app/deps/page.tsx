import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import Shell from "@/components/Shell";
import DepsView from "@/components/DepsView";

export const dynamic = "force-dynamic";

export default async function DepsPage() {
  if (!(await isUiAuthenticated())) redirect("/login");
  return (
    <Shell>
      <DepsView />
    </Shell>
  );
}
