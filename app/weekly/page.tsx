import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import Shell from "@/components/Shell";
import WeeklyReview from "@/components/WeeklyReview";

export const dynamic = "force-dynamic";

export default async function WeeklyPage() {
  if (!(await isUiAuthenticated())) redirect("/login");
  return (
    <Shell>
      <WeeklyReview />
    </Shell>
  );
}
