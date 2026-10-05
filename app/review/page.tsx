import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import Shell from "@/components/Shell";
import ReviewView from "@/components/ReviewView";

export const dynamic = "force-dynamic";

export default async function ReviewPage() {
  if (!(await isUiAuthenticated())) redirect("/login");
  return (
    <Shell>
      <ReviewView />
    </Shell>
  );
}
