import { notFound, redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import { TASK_STATUSES } from "@/lib/schema";
import Shell from "@/components/Shell";
import StatusView from "@/components/StatusView";

export const dynamic = "force-dynamic";

export default async function StatusPage({ params }: { params: Promise<{ status: string }> }) {
  const { status } = await params;
  if (!(TASK_STATUSES as readonly string[]).includes(status)) notFound();
  if (!(await isUiAuthenticated())) redirect("/login");
  return (
    <Shell>
      <StatusView status={status} />
    </Shell>
  );
}
