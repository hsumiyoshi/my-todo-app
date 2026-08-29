import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import Shell from "@/components/Shell";
import HorizonView from "@/components/HorizonView";

export const dynamic = "force-dynamic";

/** デフォルトビュー: 期限ホライズン + 停滞レーダー */
export default async function Home() {
  if (!(await isUiAuthenticated())) redirect("/login");
  return (
    <Shell>
      <HorizonView />
    </Shell>
  );
}
