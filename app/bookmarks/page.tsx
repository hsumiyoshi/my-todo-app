import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import Shell from "@/components/Shell";
import BookmarksView from "@/components/BookmarksView";

export const dynamic = "force-dynamic";

/** ブックマーク(#518)。資料のリンクをいつでも開ける所(lib/bookmarks) */
export default async function BookmarksPage() {
  if (!(await isUiAuthenticated())) redirect("/login");
  return (
    <Shell>
      <BookmarksView />
    </Shell>
  );
}
