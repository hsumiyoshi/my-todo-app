import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import Shell from "@/components/Shell";
import FavorView from "@/components/FavorView";

export const dynamic = "force-dynamic";

/** 頼み事(#1826)。人から受けた頼み事を、秘書に渡す・片付ける画面(lib/favor) */
export default async function FavorsPage() {
  if (!(await isUiAuthenticated())) redirect("/login");
  return (
    <Shell>
      <FavorView />
    </Shell>
  );
}
