import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import Shell from "./Shell";
import QuickAdd from "./QuickAdd";
import TaskList from "./TaskList";

interface Props {
  view: "today" | "inbox" | "due";
  title: string;
}

export default async function ViewPage({ view, title }: Props) {
  if (!(await isUiAuthenticated())) redirect("/login");
  return (
    <Shell>
      <h1 className="view-title">{title}</h1>
      <QuickAdd />
      <TaskList view={view} />
    </Shell>
  );
}
