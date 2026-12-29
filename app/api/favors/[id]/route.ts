import { NextRequest } from "next/server";
import { answer, humanOnly, idOf } from "@/lib/favor/http";
import { favorSoon } from "@/lib/favor/soon";
import { askedFavor, dropFavor, favorBox, favorToLikeTask, favorToTask, mergeFavor, moveDay, redoFavor, splitFavor, undoTask } from "@/lib/favor/store";
import { ValidationError } from "@/lib/tasks";

/** 札を片付ける・直す(#1826)。人間の画面だけ */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const id = (await params).id;
  return answer(async () => {
    const n = idOf(id);
    const b = (await req.json().catch(() => ({}))) as { action?: unknown; item?: unknown; into?: unknown; day?: unknown };
    if (b.action === "task" || b.action === "like") {
      const task = b.action === "task" ? favorToTask(n) : favorToLikeTask(n);
      return { task: { id: task.id, seq: task.seq, title: task.title }, ...favorBox() };
    }
    if (b.action === "drop") dropFavor(n);
    else if (b.action === "split") splitFavor(n, idOf(b.item));
    else if (b.action === "merge") mergeFavor(n, idOf(b.into));
    else if (b.action === "redo") redoFavor(n);
    else if (b.action === "asked") askedFavor(n);
    else if (b.action === "undo") undoTask(n);
    else if (b.action === "day") moveDay(n, typeof b.day === "string" && b.day ? b.day : null);
    else throw new ValidationError("その操作はありません");
    favorSoon();
    return favorBox();
  });
}
