import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import Shell from "@/components/Shell";
import ItemsView from "@/components/ItemsView";

export const dynamic = "force-dynamic";

/** もの・こと・人(#893)。暮らしの項目の一覧(lib/items) */
export default async function ItemsPage() {
  if (!(await isUiAuthenticated())) redirect("/login");
  return (
    <Shell>
      <ItemsView />
    </Shell>
  );
}
