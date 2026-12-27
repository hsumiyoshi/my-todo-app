import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import PathPage from "@/components/PathPage";
import Shell from "@/components/Shell";

export const dynamic = "force-dynamic";

/** 道筋(#1757)。なぜ今これをやっているかを、考えた順に読む */
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  if (!(await isUiAuthenticated())) redirect("/login");
  return (
    <Shell>
      <PathPage id={(await params).id} />
    </Shell>
  );
}
