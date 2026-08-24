import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import Nav from "./Nav";
import QuickAdd from "./QuickAdd";
import TaskList from "./TaskList";

interface Props {
  view: "today" | "inbox" | "due";
  title: string;
}

export default async function ViewPage({ view, title }: Props) {
  if (!(await isUiAuthenticated())) redirect("/login");
  return (
    <>
      <Nav />
      <QuickAdd />
      <h1 className="view-title">{title}</h1>
      <TaskList view={view} />
    </>
  );
}
