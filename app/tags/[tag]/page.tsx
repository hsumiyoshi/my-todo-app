import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import Shell from "@/components/Shell";
import TagView from "@/components/TagView";

export const dynamic = "force-dynamic";

export default async function TagPage({ params }: { params: Promise<{ tag: string }> }) {
  const { tag } = await params;
  if (!(await isUiAuthenticated())) redirect("/login");
  return (
    <Shell>
      <TagView tag={decodeURIComponent(tag)} />
    </Shell>
  );
}
