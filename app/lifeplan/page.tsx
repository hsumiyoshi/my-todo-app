import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import Shell from "@/components/Shell";
import LifeplanView from "@/components/LifeplanView";

export const dynamic = "force-dynamic";

/** ライフプラン(#493)。タスクとは別の区画(lib/lifeplan) */
export default async function LifeplanPage() {
  if (!(await isUiAuthenticated())) redirect("/login");
  return (
    <Shell>
      <LifeplanView />
    </Shell>
  );
}
