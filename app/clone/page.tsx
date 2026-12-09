import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import Shell from "@/components/Shell";
import CloneView from "@/components/CloneView";

export const dynamic = "force-dynamic";

/** クローン(#1261)。あなたのやりたい事の表の案を、クローンが出す。決めるのはあなた */
export default async function ClonePage() {
  if (!(await isUiAuthenticated())) redirect("/login");
  return (
    <Shell>
      <CloneView />
    </Shell>
  );
}
