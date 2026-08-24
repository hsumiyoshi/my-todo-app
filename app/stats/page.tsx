import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import Nav from "@/components/Nav";
import StatsDashboard from "@/components/StatsDashboard";

export const dynamic = "force-dynamic";

export default async function StatsPage() {
  if (!(await isUiAuthenticated())) redirect("/login");
  return (
    <>
      <Nav />
      <StatsDashboard />
    </>
  );
}
