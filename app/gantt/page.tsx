import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import Shell from "@/components/Shell";
import GanttView from "@/components/GanttView";

export const dynamic = "force-dynamic";

export default async function GanttPage() {
  if (!(await isUiAuthenticated())) redirect("/login");
  return (
    <Shell>
      <GanttView />
    </Shell>
  );
}
