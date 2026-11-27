import { notFound, redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import Shell from "@/components/Shell";
import ItemView from "@/components/ItemView";

export const dynamic = "force-dynamic";

/** もの・こと・人(#893)の項目の1件。計画の段取りと、結び付いたタスク */
export default async function ItemPage({ params }: { params: Promise<{ id: string }> }) {
  if (!(await isUiAuthenticated())) redirect("/login");
  const { id } = await params;
  if (!/^\d{1,9}$/.test(id)) notFound();
  return (
    <Shell>
      <ItemView id={Number(id)} />
    </Shell>
  );
}
