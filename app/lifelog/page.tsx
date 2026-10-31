import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import Shell from "@/components/Shell";
import LifelogView from "@/components/LifelogView";

export const dynamic = "force-dynamic";

/** 記録庫(#406)。位置・決済・アプリ利用・健康・閲覧の記録を、1日ごとに時刻順で見返す */
export default async function LifelogPage() {
  if (!(await isUiAuthenticated())) redirect("/login");
  return (
    <Shell>
      <LifelogView />
    </Shell>
  );
}
