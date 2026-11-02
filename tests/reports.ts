/**
 * AIの報告(#459)のテスト用の手順。AIの報告では作業中のまま「報告待ち」になり、人間が選ぶと閉じる
 */
import { eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { tasks } from "../lib/schema";
import { completeTask, reviewTask, spawnNextRecurrence, type Task } from "../lib/tasks";

/** AIが報告し、人間が「完了にする」を選ぶ(完了者は報告したAI。日課なら次の回ができる) */
export function reportAndApprove(id: string, ai: string, report = "報告"): Task {
  completeTask(id, report, ai);
  return reviewTask(id, "approve", undefined, "human")!;
}

/**
 * 報告待ちのまま、日課の次の回が開いている形。報告で完了にしていた頃(#459 より前)の報告を移した物と、
 * 次の回が動いた後に「完了にする」を取り消した物が、この形になる(差し戻しは次の回へ引き継ぐ)
 */
export function reportWithOpenNext(id: string, ai: string, report = "報告"): void {
  completeTask(id, report, ai);
  spawnNextRecurrence(getDb().select().from(tasks).where(eq(tasks.id, id)).get()!);
}
