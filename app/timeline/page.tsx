import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import Nav from "@/components/Nav";
import QuickAdd from "@/components/QuickAdd";
import Timeline from "@/components/Timeline";

export const dynamic = "force-dynamic";

export default async function TimelinePage() {
  if (!(await isUiAuthenticated())) redirect("/login");
  return (
    <>
      <Nav />
      <QuickAdd />
      <Timeline />
    </>
  );
}
