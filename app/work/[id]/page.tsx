import Link from "next/link";
import { redirect } from "next/navigation";
import { isUiAuthenticated } from "@/lib/auth";
import { resolveTaskRef } from "@/lib/deps";
import AliasLoader from "@/components/AliasLoader";
import DraftReasonHost from "@/components/DraftReason";
import OfflineBanner from "@/components/OfflineBanner";
import TaskDetail from "@/components/TaskDetail";
import TaskModalHost from "@/components/TaskModalHost";
import ToastHost from "@/components/ToastHost";

export const dynamic = "force-dynamic";

/**
 * 作業モード(#743)。画面を左右に分けて作業する時に、1つのタスクだけを半分の幅いっぱいに出す。
 * 横のメニュー・浮かぶ窓・今日のタイムラインは出さない。アドレスは /work/番号(ブックマークにも使える)
 */
export default async function WorkPage({ params }: { params: Promise<{ id: string }> }) {
  if (!(await isUiAuthenticated())) redirect("/login");
  const { id } = await params;
  const task = resolveTaskRef(decodeURIComponent(id));
  return (
    <div className="work-app">
      <AliasLoader />
      <main className="work-main">
        <OfflineBanner />
        {task ? (
          <TaskDetail id={task.id} work />
        ) : (
          <p className="work-missing">
            そのタスクはありません。<Link href="/">ホームへ</Link>
          </p>
        )}
      </main>
      <ToastHost />
      <DraftReasonHost />
      <TaskModalHost />
    </div>
  );
}
