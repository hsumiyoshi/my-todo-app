import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import Shell from "@/components/Shell";
import ThemesView from "@/components/ThemesView";

export const dynamic = "force-dynamic";

/** 1つのテーマのページ(#736)。計画(段・メモ)と、計画に入っていないタスク */
export default async function ThemePage({ params }: { params: Promise<{ id: string }> }) {
  if (!(await isUiAuthenticated())) redirect("/login");
  const { id } = await params;
  return (
    <Shell>
      <ThemesView theme={decodeURIComponent(id)} />
    </Shell>
  );
}
