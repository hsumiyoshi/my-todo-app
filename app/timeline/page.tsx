import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import Shell from "@/components/Shell";
import TimelineView from "@/components/TimelineView";

export const dynamic = "force-dynamic";

export default async function TimelinePage() {
  if (!(await isUiAuthenticated())) redirect("/login");
  return (
    <Shell>
      <TimelineView />
    </Shell>
  );
}
