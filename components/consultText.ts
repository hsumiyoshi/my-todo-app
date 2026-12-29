import type { ApiTask } from "./types";
import { STEPS_LABEL, stepsNumbered } from "@/lib/stepRules";
import { settled } from "@/lib/talk";

/**
 * タスクの中身を、チャットに貼って相談できる文にする(#435)。
 * 入れるのは相談に要る所だけ: 題名・手順・説明・受け入れ条件・サブタスク。
 * 状態・担当・日付などの管理の欄と、やりとりは入れない(人間が「相談に要る所だけに絞る」を選んだ)。
 * 空の欄は書かない。見出しは【】にする。Markdown を読まないチャット(Slack など)に貼っても崩れない
 */
export function consultText({ task, children = [] }: { task: ApiTask; children?: ApiTask[] }): string {
  const lines = [`タスク: ${task.title.trim()}`];
  const section = (label: string, body: string | null | undefined) => {
    if (body?.trim()) lines.push("", `【${label}】`, body.trim());
  };
  // 手順(#666)は、画面と同じく説明より先に、番号つきで入れる
  if (task.steps?.length) lines.push("", `【${STEPS_LABEL}】`, stepsNumbered(task.steps));
  section("説明", task.description);
  section("受け入れ条件", task.acceptance);
  if (children.length) {
    const isDone = (c: ApiTask) => c.status !== "archived" && settled(c);
    const done = children.filter(isDone).length;
    lines.push(
      "",
      `【サブタスク(${done}/${children.length} 済み)】`,
      ...children.map((c) => `- [${isDone(c) ? "x" : " "}] ${c.title}`)
    );
  }
  return lines.join("\n") + "\n";
}
