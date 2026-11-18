import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import Shell from "@/components/Shell";
import ThemesView from "@/components/ThemesView";

export const dynamic = "force-dynamic";

/** テーマの一覧(#736)。テーマごとに、走っている計画と進み具合 */
export default async function ThemesPage() {
  if (!(await isUiAuthenticated())) redirect("/login");
  return (
    <Shell>
      <ThemesView />
    </Shell>
  );
}
