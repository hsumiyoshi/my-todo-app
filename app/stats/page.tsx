import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import Shell from "@/components/Shell";
import StatsDashboard from "@/components/StatsDashboard";

export const dynamic = "force-dynamic";

export default async function StatsPage() {
  if (!(await isUiAuthenticated())) redirect("/login");
  return (
    <Shell>
      <StatsDashboard />
    </Shell>
  );
}
