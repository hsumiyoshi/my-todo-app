import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import Shell from "@/components/Shell";
import TaskDetail from "@/components/TaskDetail";
import TaskPageHeader from "@/components/TaskPageHeader";

export const dynamic = "force-dynamic";

export default async function TaskPage({ params }: { params: Promise<{ id: string }> }) {
  if (!(await isUiAuthenticated())) redirect("/login");
  const { id } = await params;
  return (
    <Shell>
      <TaskPageHeader />
      <TaskDetail id={id} />
    </Shell>
  );
}
