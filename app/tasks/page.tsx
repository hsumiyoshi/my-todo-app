import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import Shell from "@/components/Shell";
import TasksView from "@/components/TasksView";
import { ALL_VIEW } from "@/lib/place";

export const dynamic = "force-dynamic";

/** タスク一覧の「すべて」(#644)。開いている置き場の物を、まとめて出す。状態で絞った一覧は /inbox などの道で出す */
export default async function TasksPage() {
  if (!(await isUiAuthenticated())) redirect("/login");
  return (
    <Shell>
      <TasksView status={ALL_VIEW} />
    </Shell>
  );
}
